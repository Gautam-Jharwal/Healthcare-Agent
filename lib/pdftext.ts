/**
 * Client-side PDF text extraction, using the copy of pdf.js served from
 * /public/pdfjs. Runs in the browser, so a submitted PDF is read on the
 * submitter's own machine and only its text is sent.
 */
export async function pdfToPages(file: File): Promise<string[]> {
  const url = "/pdfjs/pdf.min.mjs";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjs: any = await import(/* webpackIgnore: true */ url);
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdfjs/pdf.worker.min.mjs";
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const pages: string[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let last: number | null = null;
    let text = "";
    for (const item of content.items as { str: string; transform: number[]; hasEOL?: boolean }[]) {
      const y = Math.round(item.transform[5]);
      if (last !== null && Math.abs(y - last) > 2) text += "\n";
      text += item.str;
      if (item.hasEOL) text += "\n";
      last = y;
    }
    pages.push(text.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim());
  }
  return pages;
}

export async function readFileText(f: File): Promise<string> {
  if (f.size > 8 * 1024 * 1024) throw new Error(`${f.name} is over 8 MB. Use a smaller extract.`);
  if (/\.pdf$/i.test(f.name) || f.type === "application/pdf") return (await pdfToPages(f)).join("\n\n");
  return f.text();
}
