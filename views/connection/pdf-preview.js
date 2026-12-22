// Mozilla PDF.js, pdfjs-dist 6.5.438 (legacy build). Licenses are in ./pdfjs/.
import {getDocument, GlobalWorkerOptions} from "./pdfjs/pdf.min.mjs";

const assets=new URL("./pdfjs/",import.meta.url).href;
GlobalWorkerOptions.workerSrc=assets+"pdf.worker.min.mjs";

export async function openPdf(dlg,body,data) {
  const task=getDocument({data,cMapUrl:assets+"cmaps/",cMapPacked:true,
    standardFontDataUrl:assets+"standard_fonts/",wasmUrl:assets+"wasm/",
    isEvalSupported:false,maxImageSize:32*1024*1024});
  const active=new Map();
  let observer,closed=false;
  function release(sheet){
    const state=active.get(sheet);
    if(!state)return;
    active.delete(sheet);
    state.render?.cancel();
    sheet.replaceChildren();
  }
  function close(){
    if(closed)return;
    closed=true;
    observer?.disconnect();
    for(const sheet of active.keys())release(sheet);
    void task.destroy();
  }
  dlg.addEventListener("close",close,{once:true});
  try {
    const pdf=await task.promise;
    const first=await pdf.getPage(1);
    if(closed||!dlg.open)return;
    const base=first.getViewport({scale:1});
    const frame=document.createElement("div");
    frame.className="pdf-page";
    frame.tabIndex=0;
    frame.setAttribute("aria-label","PDF 文档，共 "+pdf.numPages+" 页");

    async function paint(sheet){
      const state={};
      active.set(sheet,state);
      const n=Number(sheet.dataset.page);
      try {
        const page=await pdf.getPage(n);
        if(active.get(sheet)!==state)return;
        const {width,height}=page.getViewport({scale:1});
        sheet.style.aspectRatio=width+"/"+height;
        const scale=Math.min(sheet.clientWidth*devicePixelRatio/width,
          8192/Math.max(width,height),Math.sqrt(12000000/(width*height)));
        const viewport=page.getViewport({scale});
        const canvas=document.createElement("canvas");
        canvas.width=Math.ceil(viewport.width);
        canvas.height=Math.ceil(viewport.height);
        canvas.setAttribute("role","img");
        canvas.setAttribute("aria-label","第 "+n+" 页，共 "+pdf.numPages+" 页");
        state.render=page.render({canvas,viewport});
        await state.render.promise;
        if(active.get(sheet)===state)sheet.append(canvas);
        page.cleanup();
      } catch {
        if(active.get(sheet)===state)sheet.textContent="第 "+n+" 页无法显示，请下载原件。";
      }
    }

    // Keep page positions stable while releasing canvases outside the reading area.
    observer=new IntersectionObserver(entries=>{
      if(closed)return;
      for(const {target,isIntersecting} of entries){
        if(!isIntersecting)release(target);
        else if(!active.has(target))void paint(target);
      }
    },{root:frame,rootMargin:"100% 0px"});
    for(let n=1;n<=pdf.numPages;n++){
      const sheet=document.createElement("div");
      sheet.className="pdf-sheet";
      sheet.dataset.page=n;
      sheet.style.aspectRatio=base.width+"/"+base.height;
      frame.append(sheet);
      observer.observe(sheet);
    }
    body.replaceChildren(frame);
  } catch(error){
    close();
    if(dlg.open)body.textContent=error?.name==="PasswordException"?
      "PDF 已加密，请下载后打开。":"PDF 无法预览，请刷新后重试或下载原件。";
  }
}
