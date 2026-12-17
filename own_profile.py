"""Account-scoped profile validation and Dashboard operations."""

import asyncio
import base64
import hashlib
import json
import secrets
from dataclasses import replace

from .config import MAX_IMAGE_BYTES, NativeConfig
from .connection_probe import identity_hash
from .login_session import LoginError
from .native_client import MediaError, NativeAPIError, NativeClient, validate_image_bytes

FIELDS = {"nickname", "signature", "patSuffix", "gender", "region"}
MIN_VERSION = (4, 10, 0)
REVIEW = "操作结果未确认，请先在微信核对，勿重复提交。"


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def valid_patch(fields):
    if not isinstance(fields, dict) or not fields or fields.keys() - FIELDS:
        return False
    for name, value in fields.items():
        if name == "region":
            if (
                not isinstance(value, dict)
                or value.keys() != {"country", "province", "city"}
                or not all(isinstance(part, str) and len(part) <= 128 for part in value.values())
            ):
                return False
        elif not isinstance(value, str):
            return False
        elif name == "nickname" and (not value.strip() or len(value.encode()) > 64):
            return False
        elif name == "patSuffix" and len(value.encode()) > 16:
            return False
        elif name == "gender" and value not in ("male", "female"):
            return False
        elif name == "signature" and sum(1 if c.isascii() else 2 for c in value) > 60:
            return False
    return True


def matches(profile, fields):
    return all(profile.get(k) == v for k, v in fields.items())


def image_result(data):
    mime = validate_image_bytes(data)
    return {"image": f"data:{mime};base64," + base64.b64encode(data).decode("ascii")}


def public_profile(value):
    fields = FIELDS | {
        "alias",
        "accountId",
        "username",
        "avatarAvailable",
        "avatarRevision",
        "syncedAt",
    }
    result = {k: value.get(k) for k in fields}
    result["cover"] = {k: value.get("cover", {}).get(k) for k in ("available", "revision")}
    return result


class ProfilePanel:
    def __init__(self, kv):
        self.kv = kv
        self.locks = {}

    async def handle(self, bot, args):
        action = args.get("action")
        params = {
            "read": set(),
            "sync": set(),
            "avatar": set(),
            "cover": set(),
            "qr-code": set(),
            "reset": set(),
            "patch": {"fields"},
            "upload": {"kind", "image"},
            "reviewed": set(),
        }
        if not isinstance(action, str) or action not in params:
            raise LoginError("未知操作", 400)
        required = {"bot_id", "action"} | params[action]
        if action not in ("read", "sync"):
            required.add("revision")
        if args.keys() != required:
            raise LoginError("参数无效", 400)
        try:
            cfg = NativeConfig.from_dict(bot)
            token = await asyncio.to_thread(cfg.load_token)
            admin = None
            if cfg.admin_token_file:
                try:
                    admin = await asyncio.to_thread(
                        replace(cfg, token="", token_file=cfg.admin_token_file).load_token
                    )
                except ValueError:
                    pass
            if action not in ("read", "sync", "avatar", "cover") and not admin:
                raise LoginError("需要可用的 Admin Token", 403)
            async with NativeClient(cfg.api_url, cfg.account_id, token) as client:
                async with self.locks.setdefault(bot["id"], asyncio.Lock()):
                    return await self.perform(client, cfg, admin, args)
        except NativeAPIError as error:
            if error.status in (401, 403):
                return {"reason": "Native 权限不足，请检查凭据与授权范围。"}
            if error.status in (404, 405):
                return {"reason": "未找到资料或接口，请确认 Native 已升级到 v4.10.0。"}
            return {"reason": "Native 请求失败，请检查连接和资料。"}
        except (ValueError, MediaError):
            return {"reason": "配置、资料或图片格式无效。"}

    async def perform(self, client, cfg, admin, args):
        action = args["action"]
        server = (await client.status()).get("serverId")
        if client.native_version and client.native_version < MIN_VERSION:
            return {"reason": "个人资料管理需要 Native v4.10.0 或更高版本。"}
        profile = public_profile(await client.own_profile(refresh=action == "sync"))
        key = "profile:" + digest([args["bot_id"], identity_hash(cfg), server, profile["username"]])
        record = await self.kv.get_kv_data(key, {})
        pending = record.get("status") == "needs_review"
        revision = digest([key, record, {k: v for k, v in profile.items() if k != "syncedAt"}])
        # Loading an avatar can change its cache revision while the form is open.
        edit_revision = digest([key, record, {k: profile[k] for k in FIELDS}])
        if action in ("read", "sync"):
            return dict(
                profile=profile,
                editable=bool(admin and server and profile["username"]),
                revision=revision,
                editRevision=edit_revision,
                pending=pending,
                mode=cfg.profile_management_mode,
                version=".".join(map(str, client.native_version or ())),
            )
        if revision != args["revision"] and not (
            action == "patch" and edit_revision == args["revision"]
        ):
            return {"reason": "账号或资料已变化，请刷新后核对。"}
        if action in ("avatar", "cover"):
            return image_result(await client.profile_image(action))
        if not server or not profile["username"]:
            return {"reason": "无法确认服务或账号身份。"}
        if action == "reviewed" and pending:
            await self.kv.put_kv_data(key, {**record, "status": "reviewed"})
            return {"ok": True}
        async with NativeClient(cfg.api_url, cfg.account_id, admin) as writer:
            if action == "qr-code":
                return image_result(await writer.profile_image(action))
            if pending:
                return {"reason": REVIEW}
            if action == "upload":
                if (
                    args["kind"] not in ("avatar", "cover")
                    or not isinstance(args["image"], str)
                    or len(args["image"]) > 4 * ((MAX_IMAGE_BYTES + 2) // 3)
                ):
                    raise ValueError
                data = base64.b64decode(args["image"], validate=True)
                validate_image_bytes(data)
            elif action == "patch":
                if not valid_patch(args["fields"]):
                    raise ValueError
            elif action != "reset":
                raise ValueError
            intent = dict(id=secrets.token_hex(16), action=action, status="needs_review")
            await self.kv.put_kv_data(key, intent)
            result = {"ok": True}
            try:
                if action == "reset":
                    result = image_result(await writer.profile_image("qr-code", reset=True))
                elif action == "upload":
                    await writer.upload_profile_image(args["kind"], data)
                else:
                    changed = await writer.update_profile(args["fields"])
                    if not matches(changed, args["fields"]):
                        return {"reason": REVIEW}
            except (NativeAPIError, MediaError) as error:
                if isinstance(error, NativeAPIError) and error.status in (
                    400,
                    401,
                    403,
                    404,
                    405,
                    413,
                    422,
                ):
                    await self.kv.put_kv_data(key, {**intent, "status": "failed"})
                    raise
                if action != "patch" or not matches(
                    await client.own_profile(refresh=True), args["fields"]
                ):
                    return {"reason": REVIEW}
            await self.kv.put_kv_data(key, {**intent, "status": "success"})
            return result
