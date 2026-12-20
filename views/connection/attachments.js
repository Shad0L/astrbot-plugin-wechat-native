// All attachment and contact strings are rendered as text, never as markup.
const labels = {admin_only:"仅管理员", selected:"仅指定会话", public:"公开"};
const bytes = n => n < 1024 ? n+" B" : n < 1048576 ? Math.ceil(n/1024)+" KiB" : (n/1048576).toFixed(1)+" MiB";
const date = t => t ? new Date(t*1000).toLocaleString() : "—";
const endpoint = "connection/attachments";

function el(tag, text="", cls="") {
  const node=document.createElement(tag);
  node.textContent=text;
  node.className=cls;
  return node;
}
function button(text, click, cls="") {
  const b=el("button",text,cls);
  b.type="button";
  b.onclick=click;
  return b;
}
function field(parent,label,name,value="",type="text",max=120) {
  const wrap=el("label",label);
  const input=el(type==="textarea"?"textarea":type==="select"?"select":"input");
  if(input.tagName==="INPUT") input.type=type;
  input.name=name;
  if (type==="checkbox") input.checked=!!value;
  else if (type==="select") for(const [key,title] of Object.entries(value)) input.add(new Option(title,key));
  else {input.maxLength=max;input.value=value??"";}
  wrap.append(input);
  parent.append(wrap);
  return input;
}
function row(...children) {
  const group=el("div","","af-row");
  group.append(...children);
  return group;
}

export function createAttachments(bridge,select) {
  const root=document.getElementById("attachments-view");
  const tab=document.getElementById("attachments-tab");
  let epoch=0;
  function show(active) {
    const current=++epoch, bot_id=select.value;
    const valid=()=>current===epoch && select.value===bot_id;
    for(const dlg of root.querySelectorAll("dialog[open]"))dlg.close();
    root.replaceChildren();
    tab.setAttribute("aria-pressed",String(active));
    root.hidden=!active;
    if(!active)return;
    const notice=el("div","正在读取附件库…","af-note");
    notice.setAttribute("role","status");
    const volume=el("div","","af-bar"), layout=el("div","","af-layout");
    const dirs=el("aside"), center=el("section"), detail=el("section");
    const list=el("div","","af-list"),filters=row();
    const search=field(filters,"搜索","search");
    search.placeholder="标题、别名、用途";
    const source=field(filters,"来源","source",{all:"全部",chat:"微信",panel:"面板"},"select");
    const status=field(filters,"状态","filter",{all:"全部",active:"已启用",disabled:"已停用"},"select");
    center.append(filters,list);
    layout.append(dirs,center,detail);
    root.append(notice,volume,layout);
    let data,selected="",folder="",revision=0;
    const dir=id=>data.directories.find(d=>d.id===id);
    const permissions=d=>labels[d.visibility]+(d.visibility==="selected"?" · "+d.targets.join("、"):"");
    function error(message) {
      if(valid()) (root.querySelector("dialog[open] .af-note")||notice).textContent=message;
    }
    async function call(action,params={}) {
      if(!valid())return;
      try {
        const res=await bridge.apiPost(endpoint,{...params,bot_id,action});
        if(!valid())return;
        if(res?.ok)return res;
        error(res?.reason||"操作未完成，请刷新核对。");
      } catch {error("附件库不可用，请检查是否启用附件库及管理员权限。");}
    }
    function modal(title) {
      const dlg=el("dialog"),body=el("div","","af-form");
      const close=button("",()=>dlg.close(),"af-close");
      close.setAttribute("aria-label","关闭");
      close.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M5 5l14 14M5 19 19 5"/></svg>';
      dlg.append(row(el("h3",title),close),el("div","","af-note"),body);
      dlg.onclose=()=>dlg.remove();
      root.append(dlg);
      dlg.showModal();
      return {dlg,body};
    }
    function confirmChange(text,run) {
      const {dlg,body}=modal("请核对变更");
      body.append(el("p",text),row(button("取消",()=>dlg.close()),button("确认保存",()=>{
        dlg.close();run();
      },"af-primary")));
    }
    async function load() {
      const seq=++revision;
      const res=await call("overview");
      if(!res || revision!==seq)return;
      data=res;
      const st=data.stats;
      notice.textContent="";
      if(st.missing)notice.append(" 缺失或损坏 "+st.missing+" 份，请重新上传。");
      if(st.orphans)notice.append(" 孤立文件 "+st.orphans+" 份。",button("清理过期残片",()=>save("gc_check")));
      const progress=el("progress");
      progress.max=st.quota;progress.value=st.used+(st.reserved||0);
      volume.replaceChildren(el("strong","附件库 · "+data.items.length+" 份"),progress,
        el("span",bytes(progress.value)+" / "+bytes(st.quota)+"　去重节省 "+bytes(Math.max(0,st.logical-st.used))),
        button("刷新",load),button("＋ 上传文件",()=>upload(),"af-primary"));
      dirs.replaceChildren(row(el("strong","资料目录"),button("新建",()=>directory())));
      if(!dir(folder))folder="";
      for(const d of [{id:"",name:"全部附件"},...data.directories]) {
        const n=data.items.filter(a=>!d.id||a.dir_id===d.id).length;
        const b=button(d.name,()=>{folder=d.id;selected="";render();});
        b.dataset.folder=d.id;
        b.append(el("small",(labels[d.visibility]||"全部")+" · "+n));
        dirs.append(b);
      }
      render();
    }
    async function save(action,v={},dlg) {
      const res=await call(action,v);
      if(!res)return;
      if(dlg)dlg.dataset.committed="true";
      dlg?.close();
      if(res.id && !action.startsWith("dir_"))selected=res.id;
      await load();
    }
    function render() {
      const d=dir(folder);
      for(const b of dirs.querySelectorAll("[data-folder]"))b.classList.toggle("af-on",b.dataset.folder===folder);
      const old=list.scrollTop;
      list.replaceChildren();
      if(d) {
        const heading=row(el("strong",d.name),el("small",permissions(d)));
        if(!d.is_system && d.id!=="inbox")heading.append(button("编辑目录权限",()=>directory(d)));
        list.append(heading,el("p",d.description));
      }
      const items=data.items.filter(a=>(!folder||a.dir_id===folder) &&
        (source.value==="all"||a.source_kind===source.value) &&
        (status.value==="all"||a.status===status.value) &&
        [a.title,a.filename,a.when_to_send,a.summary,...a.aliases].join(" ").toLowerCase().includes(search.value.trim().toLowerCase()));
      const item=items.find(a=>a.id===selected)||items[0];
      selected=item?.id||"";
      for(const a of items) {
        const b=button("",()=>{selected=a.id;layout.classList.add("af-edit");render();},a.id===selected?"af-on":"");
        const label=el("div");
        label.append(el("strong",a.title),el("small",dir(a.dir_id).name+" · "+bytes(a.byte_size)+" · "+(a.source_kind==="chat"?"微信":"面板")));
        b.append(el("code",a.ext.toUpperCase()),label,el("small",a.status==="active"?a.version_note||"已启用":"停用"));
        list.append(b);
      }
      list.scrollTop=old;
      detail.replaceChildren();
      if(item)editor(detail,item);
      else {list.append(el("p","没有匹配的附件"));layout.classList.remove("af-edit");}
    }
    for(const f of [search,source,status])f.oninput=render;
    function directory(d) {
      const {dlg,body}=modal(d?"编辑目录权限":"新建目录");
      const name=field(body,"名称","name",d?.name,"text",60);
      const desc=field(body,"用途","description",d?.description,"textarea",300);
      const vis=field(body,"可见范围","visibility",labels,"select");
      vis.value=d?.visibility||"admin_only";
      const pick=el("div","","af-form");
      body.append(pick);
      const ids=field(pick,"授权会话 ID，每行一个，离线可手动填写","targets",d?.targets.join("\n"),"textarea",16000);
      const query=field(pick,"群名或联系人","query");
      const results=el("div","","af-results");
      async function find(friends) {
        const res=await call("targets",{friends,query:query.value});
        if(!res)return;
        results.replaceChildren();
        for(const r of res.items)results.append(button(r.name+" · "+r.rule+" · "+r.room,()=>{
          ids.value=[...new Set([...ids.value.split("\n"),r.room])].filter(Boolean).join("\n");
        }));
      }
      pick.append(row(button("查找群聊",()=>find(false)),button("查找好友",()=>find(true))),results);
      vis.onchange=()=>{pick.hidden=vis.value!=="selected";};
      vis.onchange();
      const actions=row(button("保存目录",()=>{
        const v={id:d?.id,name:name.value,description:desc.value,visibility:vis.value,targets:ids.value.split("\n").map(t=>t.trim()).filter(Boolean)};
        const run=()=>save(d?"dir_update":"dir_create",v,dlg);
        if(d && permissions(d)!==permissions(v))confirmChange("目录下全部文件的权限将从 "+permissions(d)+" 改为 "+permissions(v),run);
        else run();
      },"af-primary"));
      if(d)actions.append(button("删除目录",()=>confirmChange("删除此目录，附件将移回仅管理员可见的待整理区。",()=>save("dir_delete",{id:d.id},dlg)),"af-danger"));
      body.append(actions);
    }

    function editor(parent,a,token,dlg) {
      const form=el("div","","af-form");
      parent.replaceChildren(form);
      const editing=!token;
      if(editing) {
        form.append(button("← 返回列表",()=>layout.classList.remove("af-edit"),"af-back"),el("strong",a.title),
          el("small",a.id),row(button("替换新版",()=>upload(a)),button("下载",async()=>{
            try {await bridge.download(endpoint+"/download",{bot_id,attachment_id:a.id},a.filename);}
            catch {error("无法下载原件");}
          }),button("删除",()=>confirmChange("确认删除「"+a.title+"」及无引用的原件？",()=>save("delete",{id:a.id})),"af-danger")));
      }
      const active=field(form,"启用附件","status",a.status==="active","checkbox");
      const folderInput=field(form,"所属目录","dir_id",Object.fromEntries(data.directories.map(d=>[d.id,d.name])),"select");
      folderInput.value=a.dir_id;
      const perm=el("small");
      folderInput.onchange=()=>{perm.textContent="保存后可见范围 · "+permissions(dir(folderInput.value));};
      folderInput.onchange();
      form.append(perm);
      if(editing && a.dir_id!=="inbox")form.append(button("编辑目录权限",()=>directory(dir(a.dir_id))));
      const title=field(form,"标题","title",a.title,"text",80);
      const version=field(form,"版本标注","version_note",a.version_note,"text",60);
      const when=field(form,"适用场景","when_to_send",a.when_to_send,"textarea",300);
      const stem=editing?field(form,"展示文件名 · ."+a.ext+"（后缀固定）","stem",a.filename.slice(0,-a.ext.length-1)):null;
      const aliases=field(form,"别名 · 逗号分隔，最多 8 个","aliases",a.aliases.join("，"),"text",248);
      const summary=field(form,"内容概览","summary",a.summary,"textarea",400);
      form.append(el("small","生成草稿会将文件名与部分内容发送给 AstrBot 默认对话模型。"));
      async function draft(manual) {
        const res=await call("ai_draft",{id:a.id,upload_id:token,dir_id:folderInput.value,manual});
        if(!res||!form.isConnected)return;
        const m=res.draft;
        title.value=m.title;
        version.value=m.version_note;
        if(m.aliases)aliases.value=m.aliases.join("，");
        if(m.when_to_send)when.value=m.when_to_send;
        if(m.summary)summary.value=m.summary;
        form.append(el("small","请核对草稿。已发送的数据无法撤回。"+(m.suggested_dir_id?"建议目录："+dir(m.suggested_dir_id)?.name:"")));
      }
      form.append(button("生成描述草稿",()=>draft(true)));
      if(editing) {
        const info=el("details");
        info.append(el("summary","原件校验与发送统计"),el("p",[a.filename,"原件版本 "+a.file_revision,
          "来源方式 · "+(a.source_kind==="chat"?"微信聊天":"面板上传"),
          "保存 "+date(a.created_at),"替换 "+date(a.replaced_at),"发送 "+(a.send_count||0)+" 次","上次发送 "+date(a.last_sent_at),a.sha256].join("\n")));
        form.append(info);
      }
      const actions=row(button(editing?"放弃修改":"取消",()=>editing?editor(parent,a):dlg.close()),
        button(editing?"保存修改":"入库",()=>{
          const v={id:a.id,upload_id:token,status:active.checked?"active":"disabled",title:title.value.trim(),
            version_note:version.value,when_to_send:when.value,dir_id:folderInput.value,
            aliases:aliases.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean),summary:summary.value};
          if(!v.title||v.aliases.length>8||v.aliases.some(s=>s.length>30))return error("请核对标题与别名（最多 8 个，每个 30 字）。");
          if(stem)v.filename=stem.value+"."+a.ext;
          const run=()=>save(editing?"update":"commit_upload",v,dlg);
          if(v.dir_id!==a.dir_id)confirmChange("可见范围从 "+permissions(dir(a.dir_id))+" 改为 "+permissions(dir(v.dir_id)),run);
          else run();
        },"af-primary"));
      form.append(actions);
      return draft;
    }

    function upload(a) {
      const {dlg,body}=modal(a?"替换新版 · 保留 ID 与权限":"上传文件");
      const info=el("p","单文件上限 "+bytes(data.stats.max)+"。自动识别将文件名与部分内容发送给默认模型，私有目录跳过。");
      body.append(info);
      const auto=field(body,"自动识别","auto",data.auto,"checkbox");
      const file=field(body,"点击选择或拖放文件","file","","file");
      const stage=el("div");
      body.append(stage);
      let token,sequence=0;
      auto.onchange=()=>{
        info.textContent="此开关对下一次选文件生效。已发送给默认模型的预览无法撤回。";
      };
      async function release(upload_id) {
        // 迟到的上传仍归原机器人所有，不能被当前视图的 valid() 拦截。
        try {await bridge.apiPost(endpoint,{bot_id,action:"discard",upload_id});}
        catch { /* 网络不可用时由暂存过期清理回收。 */ }
      }
      function discard() {
        const id=token;
        token=null;
        if(id && !dlg.dataset.committed)return release(id);
      }
      dlg.addEventListener("close",discard);
      if(a)auto.parentElement.hidden=true;
      async function pick(f) {
        const seq=++sequence;
        const released=discard();
        stage.replaceChildren();
        const {max,quota,used,reserved=0}=data.stats;
        if(!f || !f.size || f.size>max)return error("文件为空或超限");
        if(f.size>quota-used-reserved)return error("附件库剩余配额不足");
        const name=f.name.replace(/^[ .]+|[ .]+$/g,"");
        const ext=name.slice(name.lastIndexOf(".")+1).toLowerCase();
        if(!name.includes(".") || ext.length>20 || data.blocked_extensions?.includes(ext))return error("不支持此文件后缀");
        await released;
        if(!valid()||!dlg.open||seq!==sequence)return;
        error("");
        stage.textContent="正在校验…";
        try {
          // AstrBot rejects query strings and encodes each endpoint segment.
          const res=await bridge.upload(endpoint+"/upload/"+bot_id,f);
          if(!valid()||!dlg.open||seq!==sequence){
            if(res?.upload_id)void release(res.upload_id);
            return;
          }
          stage.replaceChildren();
          if(!res?.ok)return error(res?.reason||"上传失败");
          token=res.upload_id;
          stage.append(el("strong",res.filename));
          const target=a?.dir_id||folder||"inbox";
          if(a) {
            const version=field(stage,"版本标注","version_note",res.draft.version_note,"text",60);
            stage.append(button("确认替换",()=>save("replace_file",{id:a.id,upload_id:token,version_note:version.value},dlg),"af-primary"));
          } else {
            const fields=el("div");stage.append(fields);
            const draft=editor(fields,{...res.draft,aliases:[],dir_id:target,status:"active"},token,dlg);
            if(auto.checked && dir(target).visibility!=="admin_only")await draft(!data.auto);
          }
        } catch {if(seq===sequence){stage.replaceChildren();error("上传未完成，请检查面板连接和服务端上传限制。");}}
      }
      file.onchange=()=>pick(file.files[0]);
      body.ondragover=e=>e.preventDefault();
      body.ondrop=e=>{e.preventDefault();void pick(e.dataTransfer.files[0]);};
    }
    void load();
  }
  return {show,reset(){if(!root.hidden)show(true);}};
}
