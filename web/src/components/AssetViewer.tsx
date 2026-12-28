import { useEffect, useState } from 'react';
import type { ProjectFile } from '../storage';
import { formatBytes } from '../validation';
import { useStore } from './useStore';

/** Preview card for the selected binary asset, with its include snippet. */
export function AssetViewer({ file }: { file: ProjectFile }) {
  const store = useStore();
  const [objectUrl, setObjectUrl] = useState<string | null>(null);

  const ext = file.path.toLowerCase();
  const isImage =
    Boolean(file.bytes) && (ext.endsWith('.png') || ext.endsWith('.jpg') || ext.endsWith('.jpeg'));

  useEffect(() => {
    if (!isImage || !file.bytes) {
      setObjectUrl(null);
      return;
    }
    const copy = new Uint8Array(file.bytes);
    const mime = ext.endsWith('.png') ? 'image/png' : 'image/jpeg';
    const url = URL.createObjectURL(new Blob([copy.buffer], { type: mime }));
    setObjectUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file, isImage, ext]);

  const snippet = `\\includegraphics[width=3cm]{${file.path}}`;

  return (
    <div className="asset-card">
      <h4>{file.path}</h4>
      <p className="asset-meta">{`Binary asset · ${formatBytes(file.size)}`}</p>
      {objectUrl ? <img src={objectUrl} alt={file.path} className="asset-image-preview" /> : null}
      <div className="asset-snippet-label">LaTeX include snippet:</div>
      <code className="asset-snippet">{snippet}</code>
      <button
        type="button"
        className="btn btn-xs btn-primary"
        onClick={() => {
          void navigator.clipboard?.writeText(snippet);
          store.status(`Copied snippet for ${file.path}`, 'ok');
        }}
      >
        Copy LaTeX snippet
      </button>
    </div>
  );
}
