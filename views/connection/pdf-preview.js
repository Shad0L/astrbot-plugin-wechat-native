// Mozilla PDF.js, pdfjs-dist 6.5.438 (legacy build). Licenses are in ./pdfjs/.
import {getDocument, GlobalWorkerOptions, PDFDataRangeTransport} from "./pdfjs/pdf.min.mjs";

const assets=new URL("./pdfjs/",import.meta.url).href;
GlobalWorkerOptions.workerSrc=assets+"pdf.worker.min.mjs";

export async function openPdf(dlg,body,size,read) {
  const first=await read(0);
  let task,render,observer,closed=false,revision=0;
  function close(){
    if(closed)return;
    closed=true;
    revision++;
    observer?.disconnect();
    render?.cancel();
    void task?.destroy();
  }
  function fail(error){
    if(closed||!dlg.open)return;
    close();
    body.textContent=error?.name==="PasswordException"?
      "PDF 已加密，请下载后打开。":"PDF 无法预览，请刷新后重试或下载原件。";
  }
  dlg.addEventListener("close",close,{once:true});
  // The first authenticated chunk verifies the file. PDF.js may ask for several
  // contiguous chunks in one range, including the document's cross-reference table.
  const source={};
  if(first.length===size)source.data=first;
  else {
    const range=new PDFDataRangeTransport(size,first,true);
    range.requestDataRange=async (begin,end)=>{
      try {
        const data=new Uint8Array(end-begin);
        for(let pos=begin;pos<end&&!closed;){
          const chunk=await read(pos);
          if(!chunk.length)throw new Error();
          data.set(chunk.subarray(0,end-pos),pos-begin);
          pos+=chunk.length;
        }
        if(!closed)range.onDataRange(begin,data);
      } catch(error){fail(error);}
    };
    Object.assign(source,{range,rangeChunkSize:first.length,disableStream:true,disableAutoFetch:true});
  }
  try {
    task=getDocument({...source,cMapUrl:assets+"cmaps/",cMapPacked:true,
      standardFontDataUrl:assets+"standard_fonts/",wasmUrl:assets+"wasm/",
      isEvalSupported:false,maxImageSize:32*1024*1024});
    const pdf=await task.promise;
    if(closed||!dlg.open)return;
    body.innerHTML=`
      <div class="pdf-controls">
        <button class="btn btn-sm" data-prev>上一页</button>
        <input class="input" type="number" aria-label="页码" min="1" value="1">
        <span data-total></span>
        <button class="btn btn-sm" data-next>下一页</button>
        <button class="btn btn-sm" data-out aria-label="缩小">−</button>
        <button class="btn btn-sm" data-fit>适应宽度</button>
        <button class="btn btn-sm" data-in aria-label="放大">+</button>
      </div>
      <form class="pdf-search">
        <input class="input" type="search" aria-label="搜索文档" placeholder="搜索文档文字">
        <button class="btn btn-sm">查找匹配页</button>
      </form>
      <div class="pdf-page" tabindex="0" aria-label="PDF 页面"><canvas role="img"></canvas></div>`;
    const find=selector=>body.querySelector(selector);
    const frame=find(".pdf-page"), canvas=find("canvas"), input=find("[type=number]");
    const prev=find("[data-prev]"),next=find("[data-next]");
    const smaller=find("[data-out]"),larger=find("[data-in]"),fit=find("[data-fit]");
    const status=document.createElement("span");
    status.setAttribute("role","status");
    dlg.querySelector(".dlg-foot").prepend(status);
    const count=pdf.numPages;
    input.max=count;
    find("[data-total]").textContent="/ "+count;
    let current=1,zoom=1;
    async function show(number,notice=""){
      if(closed)return;
      const id=++revision;
      render?.cancel();
      current=Math.min(count,Math.max(1,Math.trunc(number)||current));
      input.value=current;
      prev.disabled=current===1;
      next.disabled=current===count;
      smaller.disabled=zoom<=0.5;
      larger.disabled=zoom>=3;
      fit.textContent=zoom===1?"适应宽度":Math.round(zoom*100)+"%";
      status.textContent="正在渲染…";
      try {
        const page=await pdf.getPage(current);
        if(id!==revision)return;
        const base=page.getViewport({scale:1});
        const width=Math.max(1,frame.clientWidth-16)*zoom;
        const scale=Math.min(width*devicePixelRatio/base.width,
          8192/Math.max(base.width,base.height),Math.sqrt(12000000/(base.width*base.height)));
        const viewport=page.getViewport({scale});
        canvas.width=Math.ceil(viewport.width);
        canvas.height=Math.ceil(viewport.height);
        canvas.style.width=width+"px";
        canvas.removeAttribute("aria-label");
        frame.scrollTo(0,0);
        render=page.render({canvas,viewport});
        await render.promise;
        if(id!==revision)return;
        const label="第 "+current+" 页，共 "+count+" 页";
        canvas.setAttribute("aria-label",label);
        status.textContent=notice||label;
        page.cleanup();
      } catch(error){if(id===revision)fail(error);}
    }
    prev.onclick=()=>show(current-1);
    next.onclick=()=>show(current+1);
    input.onchange=()=>show(input.valueAsNumber);
    input.onkeydown=e=>{if(e.key==="Enter")input.blur();};
    smaller.onclick=()=>{zoom-=0.25;show(current);};
    larger.onclick=()=>{zoom+=0.25;show(current);};
    fit.setAttribute("aria-label","适应宽度");
    fit.onclick=()=>{zoom=1;show(current);};
    let lastQuery="";
    find("form").onsubmit=async e=>{
      e.preventDefault();
      const query=find("[type=search]").value.trim().toLowerCase();
      if(!query)return;
      const id=++revision,start=current-1+Number(query===lastQuery);
      lastQuery=query;
      try {
        for(let i=0;i<count;i++){
          const n=(start+i)%count+1;
          status.textContent="正在搜索第 "+n+" 页…";
          const page=await pdf.getPage(n);
          if(id!==revision)return;
          const content=await page.getTextContent();
          if(id!==revision)return;
          page.cleanup();
          if(content.items.map(item=>item.str).join("").toLowerCase().includes(query)){
            await show(n,"第 "+n+" 页包含匹配文字");
            return;
          }
        }
        await show(current,"未找到匹配文字");
      } catch(error){if(id===revision)fail(error);}
    };
    let width=0;
    observer=new ResizeObserver(()=>{
      if(width!==frame.clientWidth){
        width=frame.clientWidth;
        if(width)show(current);
      }
    });
    observer.observe(frame);
  } catch(error){fail(error);}
}
