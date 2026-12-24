export const PREVIEW_WIDTH = 96;
export const PREVIEW_HEIGHT = 124;

const nextFrame = async (): Promise<void> =>
  new Promise((resolve) => {
    requestAnimationFrame(() => resolve());
  });

export interface PreviewSize {
  readonly width: number;
  readonly height: number;
}

const cardPreviewSize: PreviewSize = { width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT };

export const drawFirstPage = async (
  url: string,
  canvas: HTMLCanvasElement,
  cancel: AbortSignal,
  size: PreviewSize = cardPreviewSize,
): Promise<void> => {
  const [pdfjs, worker] = await Promise.all([
    import('pdfjs-dist'),
    import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const loading = pdfjs.getDocument({ url, withCredentials: true });
  const stop = (): void => {
    loading.destroy().catch(() => undefined);
  };
  cancel.addEventListener('abort', stop);
  try {
    const document = await loading.promise;
    const page = await document.getPage(1);
    const natural = page.getViewport({ scale: 1 });
    const fit = Math.min(size.width / natural.width, size.height / natural.height);
    const density = globalThis.devicePixelRatio || 1;
    const viewport = page.getViewport({ scale: fit * density });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / density)}px`;
    canvas.style.height = `${Math.floor(viewport.height / density)}px`;
    await page.render({ canvas, viewport }).promise;
    await nextFrame();
  } finally {
    cancel.removeEventListener('abort', stop);
    stop();
  }
};
