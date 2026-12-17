const byId = id => document.getElementById(id);
const labels = {nickname: "昵称", gender: "性别", region: "地区", signature: "个性签名", patSuffix: "拍一拍"};
const genders = {unspecified: "未设置", male: "男", female: "女"};
const regions = {country: "国家或地区", province: "省份", city: "城市"};
const modes = {disabled: "关闭", read: "仅查看", edit: "查看和修改"};

function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function button(text, onclick, className) {
  const node = element("button", text, className);
  node.type = "button";
  node.onclick = onclick;
  return node;
}

function line(name, value, copy = false) {
  const row = element("div", "", "profile-line");
  row.append(element("span", name), element("span", value || "未设置"));
  if (copy && value) {
    const copyButton = button("复制", async () => {
      try {
        await navigator.clipboard.writeText(value);
        copyButton.textContent = "已复制";
      } catch {
        copyButton.textContent = "请手动复制";
      }
    }, "copy");
    row.append(copyButton);
  }
  return row;
}

export function createProfileView(bridge, select) {
  const overview = byId("overview-view");
  const account = byId("account-view");
  const content = byId("profile-content");
  const notice = byId("profile-notice");
  const modal = byId("profile-dialog");
  const body = byId("dialog-body");
  const error = byId("dialog-error");
  const images = {avatar: byId("profile-avatar"), cover: byId("view-cover")};
  let online = false, login = false, epoch = 0, dialogId = 0;
  let info = null, busy = false, signal, checkingSignal = false;
  let dirty = false, stale = false;

  // The bridge supports request/response only. Watch the running adapter's
  // own-contact SSE counter without opening a second Native stream.
  async function checkSignal() {
    if (checkingSignal || document.hidden || account.hidden || !online || busy || !info) return;
    const ticket = epoch;
    checkingSignal = true;
    try {
      const next = await bridge.apiPost("connection/profile", {bot_id: select.value, action: "signal"});
      if (ticket !== epoch || !Number.isInteger(next.signal)) return;
      if (signal !== undefined && signal !== next.signal) load();
      signal = next.signal;
    } catch {
      // The regular 30-second connection check also refreshes the profile.
    } finally {
      checkingSignal = false;
    }
  }
  setInterval(checkSignal, 3000);

  function call(action, fields = {}) {
    const params = {bot_id: select.value, action, ...fields};
    if (!["read", "sync"].includes(action)) params.revision = info.revision;
    return bridge.apiPost("connection/profile", params);
  }

  function showAccount(active) {
    overview.hidden = active;
    account.hidden = !active;
    byId("overview-tab").setAttribute("aria-pressed", String(!active));
    byId("account-tab").setAttribute("aria-pressed", String(active));
    byId("go-login").hidden = active || !login;
    if (active && online) load();
    if (!active) clear();
  }

  function clear() {
    epoch++;
    busy = false;
    info = null;
    signal = undefined;
    modal.close();
    content.hidden = true;
    notice.textContent = "";
    for (const id of ["profile-name", "profile-signature", "profile-alias", "profile-fields", "profile-info"]) {
      byId(id).replaceChildren();
    }
    for (const parent of Object.values(images)) parent.querySelector("img").removeAttribute("src");
  }

  function connection(result) {
    online = result.health === "online" || result.wechat_online === true;
    const needsLogin = result.health === "offline" && result.auth_state === "unauthenticated";
    const firstLogin = needsLogin && !login;
    login = needsLogin;
    if (!online) clear();
    if (firstLogin) showAccount(true);
    byId("go-login").hidden = !login || !account.hidden;
    if (online && !account.hidden) load();
    else if (!online && !login && byId("login-panel").hidden) {
      notice.textContent = "请检查连接状态，恢复在线后可管理资料。";
    }
  }

  async function load(sync = false) {
    if (busy || !online || account.hidden || document.hidden) return;
    const ticket = ++epoch;
    busy = true;
    if (!info) notice.textContent = "正在读取微信资料…";
    if (sync) notice.textContent = "正在从微信同步资料…";
    try {
      const next = await call(sync ? "sync" : "read");
      if (ticket !== epoch) return;
      if (!next.profile) {
        clear();
        notice.textContent = next.reason || "未获取资料，请检查管理员权限。";
        return;
      }
      if (modal.open) {
        if (next.revision !== info.revision) {
          stale = true;
          for (const button of body.querySelectorAll(".primary,.danger")) button.disabled = true;
          error.textContent = "资料已变化，请保留草稿并关闭后重新核对。";
        }
        return;
      }
      const previous = info;
      info = next;
      render();
      if (sync) notice.textContent = "资料已同步。" + notice.textContent;
      const assets = [];
      for (const [kind, parent] of Object.entries(images)) {
        const img = parent.querySelector("img");
        const available = kind === "avatar" ? info.profile.avatarAvailable : info.profile.cover?.available;
        if (available && previous?.revision === info.revision && img.hasAttribute("src") && !sync) continue;
        img.hidden = true;
        img.removeAttribute("src");
        if (kind === "cover") parent.hidden = true;
        else parent.querySelector("span").hidden = false;
        if (!available) continue;
        assets.push(call(kind).then(data => {
          if (ticket !== epoch) return;
          if (!data.image) throw new Error();
          img.src = data.image;
          img.hidden = parent.hidden = false;
          if (kind === "avatar") parent.querySelector("span").hidden = true;
        }));
      }
      const results = await Promise.allSettled(assets);
      if (ticket === epoch && results.some(r => r.status === "rejected")) {
        notice.textContent += " 图片读取失败，请检查媒体权限或刷新重试。";
      }
    } catch {
      if (ticket !== epoch) return;
      clear();
      notice.textContent = "读取失败，请检查 Dashboard 管理员权限和 Native 连接。";
    } finally {
      if (ticket === epoch) {
        busy = false;
        if (signal === undefined) checkSignal();
      }
    }
  }

  function render() {
    const p = info.profile;
    const editable = info.editable && !info.pending;
    notice.textContent = info.pending ? "上次操作结果未确认，请在微信核对后再继续。" :
      info.editable ? "" : "只读模式，请检查 Admin Token 和 Native 服务身份。";
    byId("profile-name").textContent = p.nickname;
    byId("profile-alias").textContent = "微信号：" + (p.alias || "未设置");
    byId("profile-signature").textContent = p.signature;
    const fields = {...p, gender: genders[p.gender], region: Object.keys(regions).map(k => p.region?.[k]).filter(Boolean).join(" · ")};
    byId("profile-fields").replaceChildren(...Object.entries(labels).map(([k, name]) => line(name, fields[k])));
    byId("profile-info").replaceChildren(
      line("微信号", p.alias, true), line("账号 ID", p.accountId, true),
      line("机器人 ID", select.value, true), line("Native 版本", info.version || "未知"),
      line("管理权限", editable ? "可编辑" : "只读"), line("私聊管理", modes[info.mode]),
      line("上次同步", p.syncedAt ? new Date(p.syncedAt).toLocaleString("zh-CN") : "未获取")
    );
    for (const id of ["change-avatar", "change-cover", "edit-profile"]) byId(id).disabled = !editable;
    byId("personal-qr").disabled = !info.editable;
    byId("profile-review").hidden = !info.pending || !info.editable;
    content.hidden = false;
  }

  function dialog(title, ...items) {
    dialogId++;
    stale = dirty = false;
    byId("dialog-title").textContent = title;
    error.textContent = "";
    body.replaceChildren(...items);
    if (!modal.open) modal.showModal();
    return dialogId;
  }

  function actions(...items) {
    const row = element("div", "", "profile-actions");
    row.append(...items);
    return row;
  }

  async function submit(action, fields = {}) {
    if (stale) return;
    if (busy) {
      error.textContent = "正在加载，请稍后再试。";
      return;
    }
    busy = true;
    const ticket = epoch, id = dialogId;
    body.inert = true;
    error.textContent = "处理中…";
    try {
      const data = await call(action, fields);
      if (ticket !== epoch || id !== dialogId || !modal.open) return;
      if (data.image) qrDialog(data.image);
      else if (data.ok) modal.close();
      else error.textContent = data.reason || "请刷新核对结果。";
    } catch {
      if (id === dialogId) error.textContent = "请求失败，请关闭后刷新核对，勿重复提交。";
    } finally {
      if (ticket === epoch) {
        busy = false;
        body.inert = false;
        if (!modal.open && dialogId !== id) load();
      }
    }
  }

  function edit() {
    const p = info.profile;
    const form = element("form");
    const inputs = {};
    const preview = element("small");
    const save = button("保存修改", () => submit("patch", {fields: changes()}), "primary");
    const bytes = text => new TextEncoder().encode(text).length;
    const changes = () => {
      const fields = {};
      for (const key of Object.keys(labels)) {
        if (key === "region") {
          const region = Object.fromEntries(Object.keys(regions).map(k => [k, inputs[k].value]));
          if (Object.keys(region).some(k => region[k] !== (p.region?.[k] || ""))) fields.region = region;
        } else if (inputs[key].value !== (p[key] || "")) fields[key] = inputs[key].value;
      }
      return fields;
    };
    function add(key, label, value) {
      const row = element("label", "", "profile-line");
      const field = element(key === "gender" ? "select" : "input");
      if (key === "gender") {
        for (const [v, name] of Object.entries(genders)) {
          if (v !== "unspecified" || v === value) field.add(new Option(name, v));
        }
      }
      field.value = value || "";
      inputs[key] = field;
      row.append(element("span", label), field);
      form.append(row);
    }
    for (const [key, name] of Object.entries(labels)) {
      if (key === "region") {
        for (const [k, label] of Object.entries(regions)) add(k, label, p.region?.[k]);
      } else add(key, name, p[key]);
    }
    form.oninput = () => {
      const nick = bytes(inputs.nickname.value), pat = bytes(inputs.patSuffix.value);
      const sig = Array.from(inputs.signature.value).reduce((n,c) => n + (c.codePointAt(0) < 128 ? 1 : 2), 0);
      preview.textContent = "昵称 " + nick + "/64 字节 · 签名 " + sig + "/60 · 后缀 " + pat +
        "/16 字节。预览：朋友拍了拍我" + inputs.patSuffix.value;
      dirty = Object.keys(changes()).length > 0;
      save.disabled = stale || !dirty || !inputs.nickname.value.trim() || nick > 64 || pat > 16 || sig > 60;
    };
    form.onsubmit = e => e.preventDefault();
    form.append(preview, actions(button("取消", requestClose), save));
    dialog("编辑个人资料", form);
    form.oninput();
  }

  function qrDialog(src) {
    const img = element("img");
    img.alt = "个人名片二维码";
    img.src = src;
    const download = element("a", "保存二维码");
    download.href = src;
    download.download = "wechat-qr." + src.split(";")[0].split("/")[1];
    const reset = button("重置二维码", () => {
      dialog("重置个人二维码？", element("p", "原有二维码将失效，已分享的旧码将无法继续使用。"),
        actions(button("取消", () => modal.close()), button("确认重置", () => submit("reset"), "danger")));
    }, "danger");
    reset.disabled = info.pending;
    dialog("我的二维码", img, actions(reset, download));
  }

  function photo(kind) {
    const face = kind === "avatar";
    const file = element("input");
    file.type = "file";
    file.accept = "image/jpeg,image/png,image/webp,image/gif";
    const canvas = element("canvas"), zoom = element("input");
    canvas.width = face ? 1080 : 1920;
    canvas.height = 1080;
    zoom.type = "range";
    zoom.setAttribute("aria-label", "缩放");
    zoom.min = "1"; zoom.max = "3"; zoom.step = "0.01";
    const save = button("确认更换", () => {
      const image = canvas.toDataURL(face ? "image/png" : "image/jpeg", .94).split(",")[1];
      if (image.length > 13981016) error.textContent = "图片过大，请选择较小的图片。";
      else submit("upload", {kind, image});
    }, "primary");
    canvas.hidden = zoom.hidden = save.disabled = true;
    const id = dialog(face ? "更换头像" : "更换朋友圈封面",
      element("p", "选择或拖入 10 MiB 以内的图片，拖动调整位置。动图仅保留静态画面。"),
      file, canvas, zoom, actions(save));
    file.onchange = async () => {
      const source = file.files[0];
      canvas.hidden = zoom.hidden = save.disabled = true;
      if (!source || source.size > 10485760 || !file.accept.split(",").includes(source.type)) {
        error.textContent = "请检查图片大小和格式。";
        return;
      }
      let img;
      try {
        img = await createImageBitmap(source);
      } catch {
        error.textContent = "无法读取图片。";
        return;
      }
      if (dialogId !== id || file.files[0] !== source) return;
      error.textContent = "";
      canvas.hidden = zoom.hidden = false;
      save.disabled = stale;
      dirty = true;
      zoom.value = "1";
      const w = canvas.width, h = canvas.height;
      let x = 0, y = 0, last;
      function draw() {
        const scale = Math.max(w/img.width, h/img.height) * zoom.value;
        const width = img.width * scale, height = img.height * scale;
        x = Math.min((width-w)/2, Math.max((w-width)/2, x));
        y = Math.min((height-h)/2, Math.max((h-height)/2, y));
        const ctx = canvas.getContext("2d");
        ctx.clearRect(0,0,w,h);
        ctx.drawImage(img, (w-width)/2+x, (h-height)/2+y, width, height);
      }
      canvas.onpointerdown = e => { last = e; canvas.setPointerCapture(e.pointerId); };
      canvas.onpointermove = e => {
        if (!canvas.hasPointerCapture(e.pointerId)) return;
        x += (e.clientX-last.clientX)*w/canvas.clientWidth;
        y += (e.clientY-last.clientY)*h/canvas.clientHeight;
        last = e;
        draw();
      };
      zoom.oninput = draw;
      draw();
    };
  }

  modal.onclose = () => {
    dialogId++;
    body.replaceChildren();
    body.inert = false;
    if (info && online && !account.hidden) load();
  };
  function requestClose() {
    if (!dirty || body.inert) {
      modal.close();
      return;
    }
    if (byId("discard-changes")) return;
    const prompt = actions(
      element("span", "尚有未保存的修改。"),
      button("继续编辑", () => prompt.remove()),
      button("放弃修改", () => modal.close(), "danger")
    );
    prompt.id = "discard-changes";
    body.append(prompt);
    prompt.scrollIntoView({block: "nearest"});
  }
  modal.oncancel = event => { event.preventDefault(); requestClose(); };
  byId("close-profile").onclick = requestClose;
  byId("overview-tab").onclick = () => showAccount(false);
  byId("go-login").onclick = byId("account-tab").onclick = () => showAccount(true);
  byId("sync-profile").onclick = () => load(true);
  byId("edit-profile").onclick = edit;
  byId("personal-qr").onclick = () => { dialog("我的二维码"); submit("qr-code"); };
  byId("profile-review").onclick = () => dialog("已在微信核对结果？",
    element("p", "确认后解除写入限制，不会重复上次操作。"),
    actions(button("确认已核对", () => submit("reviewed"), "primary")));
  for (const [kind, parent] of Object.entries(images)) {
    byId("change-" + kind).onclick = () => photo(kind);
    parent.onclick = () => {
      const img = parent.querySelector("img");
      if (img.hasAttribute("src")) dialog(img.alt, img.cloneNode());
      else if (info.editable && !info.pending) photo(kind);
    };
  }
  document.addEventListener("visibilitychange", () => {
    if (document.hidden && body.querySelector("a[download]")) modal.close();
    if (!document.hidden && !account.hidden && online) load();
  });
  return {connection, reset() { online = login = false; clear(); byId("go-login").hidden = true; }};
}
