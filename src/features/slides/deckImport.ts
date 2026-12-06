import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { newElementId, slidesApi, type SlideDoc, type SlidePage } from "./api";
import { newPageId } from "./pages";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const MAX_PDF_PAGES = 120;
const TARGET_WIDTH_PX = 1600;

function titleFromPath(path: string): string {
  const base = path.split(/[/\\]/).pop() ?? "Imported Deck";
  const stem = base.replace(/\.(pdf|pptx)$/i, "").trim();
  return stem || "Imported Deck";
}

/**
 * Renders every page of a PDF buffer onto an offscreen canvas and saves it as a
 * full-bleed multi-page freeform slide deck.
 */
export async function importPdfBytesAsSlide(
  title: string,
  bytes: Uint8Array,
  onProgress?: (page: number, total: number) => void,
): Promise<SlideDoc> {
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  const count = Math.min(pdf.numPages, MAX_PDF_PAGES);
  if (count === 0) {
    throw new Error("PDF contains no pages.");
  }

  const pages: SlidePage[] = [];
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas rendering context unavailable.");
  }

  for (let i = 1; i <= count; i += 1) {
    onProgress?.(i, count);
    const page = await pdf.getPage(i);
    const baseVp = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, Math.max(0.5, TARGET_WIDTH_PX / Math.max(1, baseVp.width)));
    const vp = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, canvas, viewport: vp }).promise;

    const dataUrl = canvas.toDataURL("image/jpeg", 0.88);
    pages.push({
      id: newPageId(),
      background: "#000000",
      elements: [
        {
          id: newElementId(),
          kind: "image",
          x: 0,
          y: 0,
          w: 100,
          h: 100,
          text: "",
          font_size: 48,
          color: "#ffffff",
          align: "center",
          bold: false,
          auto_fit: false,
          image: dataUrl,
        },
      ],
    });
  }

  return slidesApi.save({
    id: null,
    title: title.trim() || "Imported PDF",
    kind: "freeform",
    pages,
    updated_at: 0,
  });
}

export async function importDeckFilePath(
  path: string,
  onProgress?: (status: string) => void,
): Promise<SlideDoc> {
  const lower = path.toLowerCase();
  if (lower.endsWith(".pptx")) {
    onProgress?.("Importing PowerPoint deck…");
    return slidesApi.importPptx(path);
  }
  if (lower.endsWith(".pdf")) {
    onProgress?.("Reading PDF…");
    const raw = await slidesApi.readPdfBytes(path);
    return importPdfBytesAsSlide(titleFromPath(path), new Uint8Array(raw), (p, total) => {
      onProgress?.(`Rendering PDF page ${p}/${total}…`);
    });
  }
  throw new Error("Unsupported file type. Select a .pptx or .pdf presentation.");
}
