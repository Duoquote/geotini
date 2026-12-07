// Files dropped anywhere on the page, and anything pasted outside a text
// box. While a file is dragged over the page, an overlay says what a drop
// will do.

import { useSignal } from '@preact/signals';
import type { JSX } from 'preact';
import { useEffect } from 'preact/hooks';
import { openFiles, replaceWith } from '../state/store.ts';
import { Icon } from './Icon.tsx';

const hasFiles = (e: DragEvent): boolean => e.dataTransfer?.types.includes('Files') ?? false;

export function Drop(): JSX.Element | null {
  const over = useSignal(false);

  useEffect(() => {
    // dragenter and dragleave fire for every element the pointer crosses,
    // so count them to know when it has left the page.
    let depth = 0;
    const enter = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      over.value = true;
    };
    const move = (e: DragEvent): void => {
      if (!hasFiles(e) || !e.dataTransfer) return;
      // Without this the browser opens the file itself.
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) over.value = false;
    };
    const drop = (e: DragEvent): void => {
      depth = 0;
      over.value = false;
      if (!hasFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      openFiles([...e.dataTransfer.files]);
    };
    // A paste with the focus in a text box is that box's business.
    const paste = (e: ClipboardEvent): void => {
      if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
      const files = [...(e.clipboardData?.files ?? [])];
      const text = e.clipboardData?.getData('text/plain') ?? '';
      if (files.length > 0) openFiles(files);
      else if (text.trim() !== '') replaceWith(text);
      else return;
      e.preventDefault();
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', move);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    document.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', move);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      document.removeEventListener('paste', paste);
    };
  }, []);

  if (!over.value) return null;
  return (
    <div class="drop" role="status">
      <div class="drop__box">
        <Icon name="file" size={32} />
        <p class="drop__title">Drop it to open it</p>
        <p class="drop__sub">
          GeoJSON, geotini strings, WKT, WKB, KML, GPX, TopoJSON, CSV, FlatGeobuf or a zipped
          Shapefile. The file stays in your browser.
        </p>
      </div>
    </div>
  );
}
