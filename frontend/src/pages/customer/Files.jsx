import { useState, useEffect, useRef } from 'react';
import Layout from '../../components/Layout';
import Sidebar from '../../components/Sidebar';
import { NavToggle, NavBackdrop } from '../../components/MobileNav';
import { useAuth } from '../../hooks/useAuth';
import { listFiles, uploadFile, downloadFile, deleteFile } from '../../api/files';
import { formatBytes, getFileType } from '../../utils/format';
import { getSharedFiles, removeSharedFiles } from '../../utils/sharedFiles';
import { I } from '../../components/Icons';
import { useModalFocus, MOBILE_QUERY } from '../../hooks/useModalFocus';

// ─── Detail Rail ────────────────────────────────────────────────────────────

// A tap opens a folder; a mouse click only selects it (double-click opens). Decided per
// event from the pointer that made it, since touchscreen laptops can have both.
const isTouchClick = e => {
  const type = e.nativeEvent?.pointerType;
  if (type) return type !== 'mouse';
  return window.matchMedia?.('(hover: none)').matches; // browsers whose click isn't a PointerEvent
};

const PREVIEW_SIZE_LIMIT = 50 * 1024 * 1024; // auto-fetch up to 50 MB

function DetailRail({ file, onClose, onDelete, token }) {
  const railRef = useRef(null);
  // Full-screen on phones, so it behaves as a modal dialog there.
  const [isSheet] = useState(() => window.matchMedia?.(MOBILE_QUERY).matches ?? false);
  useModalFocus(() => railRef.current, isSheet, onClose);
  const fileType = file ? getFileType(file.name) : null;
  const isImage = fileType === 'img';
  const isVideo = fileType === 'video';
  const isAudio = fileType === 'audio';
  const isPreviewable = isImage || isVideo || isAudio;

  const [previewUrl, setPreviewUrl] = useState(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [previewLoaded, setPreviewLoaded] = useState(false);

  // Auto-fetch images and small videos/audio; show a "Load preview" button for large files
  const autoFetch = isPreviewable && file && file.size <= PREVIEW_SIZE_LIMIT;

  useEffect(() => {
    setPreviewUrl(null);
    setPreviewLoaded(false);
    if (autoFetch) fetchPreview();
  }, [file?.key]);

  async function fetchPreview() {
    setLoadingPreview(true);
    let objectUrl;
    try {
      const blob = await downloadFile(token, file.key);
      objectUrl = URL.createObjectURL(blob);
      setPreviewUrl(objectUrl);
      setPreviewLoaded(true);
    } catch {
      setPreviewUrl(null);
    } finally {
      setLoadingPreview(false);
    }
    return () => { if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }

  async function handleDownload() {
    const blob = await downloadFile(token, file.key);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!file) return null;

  function PreviewContent() {
    if (loadingPreview) {
      return <div style={{ color: 'var(--fg-3)', fontSize: '12px' }}>Loading preview…</div>;
    }

    if (isImage && previewUrl) {
      return (
        <img src={previewUrl} alt={file.name}
          style={{ maxWidth: '100%', maxHeight: '180px', objectFit: 'contain', borderRadius: '6px' }} />
      );
    }

    if (isVideo && previewUrl) {
      return (
        <video controls src={previewUrl}
          style={{ width: '100%', borderRadius: '6px', maxHeight: '180px', background: '#000' }} />
      );
    }

    if (isAudio && previewUrl) {
      return (
        <audio controls src={previewUrl} style={{ width: '100%', marginTop: '8px' }} />
      );
    }

    if (isPreviewable && !previewLoaded && file.size > PREVIEW_SIZE_LIMIT) {
      return (
        <button className="btn" onClick={fetchPreview} style={{ fontSize: '12px' }}>
          {I.eye({ size: 13 })} Load preview ({formatBytes(file.size)})
        </button>
      );
    }

    return (
      <div className={`ico ${fileType}`} style={{ width: 48, height: 48, fontSize: '14px' }}>
        {I.file({ size: 24 })}
      </div>
    );
  }

  return (
    <div
      className="rail"
      ref={railRef}
      tabIndex={-1}
      role={isSheet ? 'dialog' : 'complementary'}
      aria-modal={isSheet || undefined}
      aria-label={file ? `Details for ${file.name}` : 'Details'}
    >
      <div className="rail-hd">
        <span className="title">Details</span>
        <button className="icon-btn" onClick={onClose} aria-label="Close details" style={{ border: 'none', cursor: 'pointer' }}>
          {I.chevR({ size: 16 })}
        </button>
      </div>

      <div className="preview-card">
        <div className="preview" style={{ height: isAudio ? 'auto' : '200px', minHeight: '60px' }}>
          <PreviewContent />
        </div>
        <div className="preview-meta">
          <div className="nm" title={file.name}>{file.name}</div>
          <div className="sz">{formatBytes(file.size)}</div>
        </div>
      </div>

      <div className="action-row">
        <button className="btn" onClick={handleDownload}>
          {I.download({ size: 14 })} Download
        </button>
        <button className="btn danger" onClick={() => onDelete(file.key)}>
          {I.trash({ size: 14 })} Delete
        </button>
      </div>

      <div className="rail-section">
        <h4>Object info</h4>
        <dl className="kv">
          <dt>Name</dt>
          <dd className="id">{file.name}</dd>
          <dt>Size</dt>
          <dd>{formatBytes(file.size)}</dd>
          <dt>Modified</dt>
          <dd>{new Date(file.modified).toLocaleString()}</dd>
          <dt>Type</dt>
          <dd>{getFileType(file.name)}</dd>
          <dt>Key</dt>
          <dd className="id">{file.key}</dd>
        </dl>
      </div>
    </div>
  );
}

// ─── New Folder Modal ────────────────────────────────────────────────────────

function NewFolderModal({ prefix, onConfirm, onCancel }) {
  const [name, setName] = useState('');
  const inputRef = useRef();

  useEffect(() => { inputRef.current?.focus(); }, []);

  function handleSubmit(e) {
    e.preventDefault();
    const trimmed = name.trim().replace(/\//g, '');
    if (trimmed) onConfirm(prefix + trimmed + '/');
  }

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'oklch(0 0 0 / .6)',
      display: 'grid', placeItems: 'center', zIndex: 200,
    }}>
      <form
        className="modal-card"
        onSubmit={handleSubmit}
        style={{
          background: 'var(--bg-2)', border: '1px solid var(--line-soft)',
          borderRadius: 'var(--radius)', padding: '24px', width: '340px',
        }}
      >
        <h3 style={{ margin: '0 0 16px', fontSize: '15px', fontWeight: 600 }}>New Folder</h3>
        <input
          ref={inputRef}
          value={name}
          onChange={e => setName(e.target.value)}
          placeholder="folder-name"
          style={{
            width: '100%', padding: '10px 12px', marginBottom: '16px',
            background: 'var(--bg)', border: '1px solid var(--line-soft)',
            borderRadius: '8px', color: 'var(--fg)', fontFamily: 'inherit',
            fontSize: '13px', boxSizing: 'border-box',
          }}
        />
        <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
          <button type="button" className="btn ghost" onClick={onCancel}>Cancel</button>
          <button type="submit" className="btn primary" disabled={!name.trim()}>Create</button>
        </div>
      </form>
    </div>
  );
}

// ─── Main Files Page ─────────────────────────────────────────────────────────

export default function Files() {
  const { token, user } = useAuth();
  const [files, setFiles] = useState([]);
  const [folders, setFolders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [nextToken, setNextToken] = useState(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const listSeq = useRef(0); // ignores pages that arrive after the folder changed
  const [error, setError] = useState('');
  const [loadFailed, setLoadFailed] = useState(false); // the listing on screen may be stale
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null); // { current, total, fileName, percent }
  const [prefix, setPrefix] = useState('');
  const prefixRef = useRef(prefix); // the folder on screen; handler closures can hold an older one
  const [selectedFile, setSelectedFile] = useState(null);
  const [noBucket, setNoBucket] = useState(false);
  const [showNewFolder, setShowNewFolder] = useState(false);
  const [sharedFiles, setSharedFiles] = useState([]); // [{ key, file }]
  const uploadedShares = useRef(new Set()); // keys uploaded but not yet removed from the inbox
  const [shareFailed, setShareFailed] = useState(
    () => new URLSearchParams(window.location.search).get('shared') === 'failed'
  );
  const fileInputRef = useRef();

  useEffect(() => { prefixRef.current = prefix; }, [prefix]); // declared before the load effect so it runs first

  // Files shared into the installed app from another app (see public/sw.js)
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('shared')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  useEffect(() => {
    let current = true;
    getSharedFiles(user?.id).then(found => { if (current) setSharedFiles(found); });
    return () => { current = false; };
  }, [user?.id]);

  useEffect(() => {
    if (!token) return;
    loadFiles();
  }, [token, prefix]);

  async function loadFiles() {
    if (prefix !== prefixRef.current) return; // a reload from a folder the user has since left
    const seq = ++listSeq.current;
    setLoading(true);
    setLoadingMore(false);
    setNextToken(null); // never reuse the previous listing's token, even if this load fails
    setError('');
    setLoadFailed(false);
    setNoBucket(false);
    try {
      const result = await listFiles(token, prefix);
      if (seq !== listSeq.current) return;
      setFiles(result.files);
      setFolders(result.folders);
      setNextToken(result.next_token || null);
    } catch (err) {
      if (seq !== listSeq.current) return;
      if (err.code === 'bucket_not_found') {
        setNoBucket(true);
      } else {
        setError(err.message);
        setLoadFailed(true);
      }
    } finally {
      if (seq === listSeq.current) setLoading(false);
    }
  }

  async function loadMore() {
    if (!nextToken || loadingMore) return;
    const seq = listSeq.current;
    setLoadingMore(true);
    setError('');
    try {
      const result = await listFiles(token, prefix, nextToken);
      if (seq !== listSeq.current) return;
      setFiles(f => [...f, ...result.files]);
      setFolders(f => [...f, ...result.folders]);
      setNextToken(result.next_token || null);
    } catch (err) {
      if (seq === listSeq.current) setError(err.message);
    } finally {
      if (seq === listSeq.current) setLoadingMore(false);
    }
  }

  async function handleUpload(e) {
    const picked = Array.from(e.target.files || []);
    if (!picked.length) return;
    e.target.value = '';
    await uploadFiles(picked);
  }

  async function uploadShared() {
    // Each file leaves the inbox as soon as it's uploaded, so retrying after a
    // failure sends only the ones that are left.
    await uploadFiles(sharedFiles.map(s => s.file), async i => {
      const { key } = sharedFiles[i];
      uploadedShares.current.add(key);
      setSharedFiles(list => list.filter(s => s.key !== key));
      await forgetUploadedShares();
    });
    await forgetUploadedShares();
    const waiting = await getSharedFiles(user?.id); // includes anything shared meanwhile
    setSharedFiles(waiting.filter(s => !uploadedShares.current.has(s.key)));
  }

  // A failure here isn't an upload failure: the key stays in uploadedShares, which
  // keeps the file from being offered again, and removal is retried next time.
  async function forgetUploadedShares() {
    const keys = [...uploadedShares.current];
    if (!keys.length) return;
    try {
      await removeSharedFiles(keys);
      keys.forEach(k => uploadedShares.current.delete(k));
    } catch (err) {
      console.warn('Could not remove uploaded files from the share inbox:', err);
    }
  }

  async function discardShared() {
    try {
      await removeSharedFiles(sharedFiles.map(s => s.key));
      setSharedFiles([]);
    } catch {
      setError('Could not discard the shared files. Please try again.');
    }
  }

  async function uploadFiles(picked, onUploaded) {
    setUploading(true);
    setError('');
    try {
      for (let i = 0; i < picked.length; i++) {
        const file = picked[i];
        setUploadProgress({ current: i + 1, total: picked.length, fileName: file.name, percent: 0 });
        await uploadFile(token, file, prefix, percent => {
          setUploadProgress(p => (p ? { ...p, percent } : p));
        });
        await onUploaded?.(i);
      }
      await loadFiles();
    } catch (err) {
      setError(err.message);
    } finally {
      setUploading(false);
      setUploadProgress(null);
    }
  }

  async function handleDelete(key) {
    if (!confirm(`Delete "${key.split('/').pop()}"?`)) return;
    try {
      await deleteFile(token, key);
      if (selectedFile?.key === key) setSelectedFile(null);
      await loadFiles();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleMkdir(path) {
    setShowNewFolder(false);
    try {
      await fetch('/api/v1/files/mkdir', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ path }),
      });
      await loadFiles();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDownload(file) {
    try {
      const blob = await downloadFile(token, file.key);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.message);
    }
  }

  function navigateInto(folderKey) {
    setPrefix(folderKey);
    setSelectedFile(null);
  }

  function navigateBack() {
    const parts = prefix.split('/').filter(Boolean);
    parts.pop();
    setPrefix(parts.length ? parts.join('/') + '/' : '');
    setSelectedFile(null);
  }

  const breadcrumbs = prefix.split('/').filter(Boolean);
  const showRail = selectedFile !== null;

  if (noBucket) {
    return (
      <Layout title="Files">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', padding: '80px 24px', textAlign: 'center', color: 'var(--fg-2)' }}>
          <div style={{ fontSize: '48px', marginBottom: '16px' }}>☁️</div>
          <h2 style={{ color: 'var(--fg)', marginBottom: '8px' }}>No storage bucket yet</h2>
          <p style={{ maxWidth: '360px', lineHeight: '1.6' }}>
            Your account doesn't have a storage bucket. Contact your administrator.
          </p>
        </div>
      </Layout>
    );
  }

  return (
    <div className={`app${showRail ? '' : ' rail-closed'}`}>
      <Sidebar />
      <NavBackdrop />

      {/* Top bar with breadcrumbs + actions */}
      <header className="topbar">
        <NavToggle />
        <div className="crumbs">
          <span className="crumb">Files</span>
          {breadcrumbs.map((crumb, i) => (
            <span key={i}>
              <span className="sep">/</span>
              <span className="crumb current">{crumb}</span>
            </span>
          ))}
        </div>
        <div className="topbar-actions">
          <button className="btn" onClick={() => setShowNewFolder(true)}>
            {I.plus({ size: 14 })} <span className="btn-label">New folder</span>
          </button>
          <button className="btn primary" onClick={() => fileInputRef.current?.click()} disabled={uploading}>
            {I.upload({ size: 14 })} <span className="btn-label">{uploading ? 'Uploading…' : 'Upload'}</span>
          </button>
          <input ref={fileInputRef} type="file" multiple onChange={handleUpload} style={{ display: 'none' }} />
        </div>
      </header>

      {/* Main content */}
      <main className="main">
        {error && (
          <div style={{ padding: '10px 14px', marginBottom: '16px', background: 'oklch(0.72 0.145 25 / .15)', border: '1px solid oklch(0.72 0.145 25 / .4)', borderRadius: '8px', color: 'var(--coral)', fontSize: '13px' }}>
            {error}
            {loadFailed && (
              <button className="btn" onClick={loadFiles} disabled={loading} style={{ marginLeft: '12px' }}>Retry</button>
            )}
          </div>
        )}

        {shareFailed && (
          <div className="share-banner" role="alert">
            <div className="share-banner-text">
              The files you shared couldn't be saved on this device, so nothing was added. Free up some space and share them again, or use Upload.
            </div>
            <button className="btn ghost" onClick={() => setShareFailed(false)}>Dismiss</button>
          </div>
        )}

        {sharedFiles.length > 0 && !uploading && (
          <div className="share-banner">
            <div className="share-banner-text">
              <div style={{ fontWeight: 500, color: 'var(--fg)' }}>
                {sharedFiles.length === 1 ? '1 file' : `${sharedFiles.length} files`} shared to Butter Cloud
                <span className="mono" style={{ color: 'var(--fg-2)', fontWeight: 400, marginLeft: '8px', fontSize: '12px' }}>
                  {formatBytes(sharedFiles.reduce((n, s) => n + s.file.size, 0))}
                </span>
              </div>
              <div className="share-banner-names">
                {sharedFiles.map(s => s.file.name).join(', ')}
              </div>
            </div>
            <div style={{ display: 'flex', gap: '8px', flexShrink: 0 }}>
              <button className="btn ghost" onClick={discardShared}>Discard</button>
              <button className="btn primary" onClick={uploadShared}>
                {I.upload({ size: 14 })} Upload to /{prefix}
              </button>
            </div>
          </div>
        )}

        {uploadProgress && (
          <div style={{ padding: '12px 16px', marginBottom: '16px', background: 'var(--bg-2)', border: '1px solid var(--line-soft)', borderRadius: 'var(--radius)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '6px', fontSize: '12px' }}>
              <span style={{ color: 'var(--fg-1)' }}>
                Uploading {uploadProgress.fileName}
                {uploadProgress.total > 1 && ` (${uploadProgress.current} of ${uploadProgress.total})`}
              </span>
              <span className="mono" style={{ color: 'var(--fg-2)' }}>{uploadProgress.percent}%</span>
            </div>
            <div style={{ height: '6px', borderRadius: '999px', background: 'var(--bg-3)', overflow: 'hidden' }}>
              <div style={{ height: '100%', width: `${uploadProgress.percent}%`, background: 'var(--butter)', borderRadius: '999px', transition: 'width 0.15s ease' }} />
            </div>
          </div>
        )}

        {/* Path bar */}
        {prefix && (
          <div className="toolbar" style={{ marginBottom: '12px' }}>
            <div className="path-bar">
              <button className="back" onClick={navigateBack} style={{ background: 'transparent', border: 'none', cursor: 'pointer', display: 'grid', placeItems: 'center' }}>
                {I.arrowL({ size: 14 })}
              </button>
              <span className="slash">/</span>
              {breadcrumbs.map((crumb, i) => (
                <span key={i} className="seg current">{crumb}</span>
              ))}
            </div>
          </div>
        )}

        {loading ? (
          <div style={{ padding: '40px', textAlign: 'center', color: 'var(--fg-2)' }}>Loading…</div>
        ) : (
          <div className="files">
            {/* Header */}
            <div className="head no-cost">
              <span></span>
              <span></span>
              <span className="sortable active">Name</span>
              <span style={{ textAlign: 'right' }}>Size</span>
              <span style={{ textAlign: 'right' }}>Modified</span>
              <span></span>
            </div>

            {/* Folders */}
            {folders.map(folder => (
              <div key={folder.key} className="row no-cost" onDoubleClick={() => navigateInto(folder.key)} onClick={e => { if (isTouchClick(e)) navigateInto(folder.key); }} style={{ cursor: 'default' }}>
                <span className="cb" />
                <div className="ico folder">{I.folder({ size: 13 })}</div>
                <div className="fname"><span className="name">{folder.name}</span></div>
                <div className="col-mute" style={{ textAlign: 'right' }}>—</div>
                <div className="col-mute" style={{ textAlign: 'right' }}>—</div>
                <div className="row-actions">
                  <button onClick={() => navigateInto(folder.key)} title="Open" style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--fg-2)', padding: '4px' }}>
                    {I.chevR({ size: 14 })}
                  </button>
                </div>
              </div>
            ))}

            {/* Files */}
            {files.map(file => (
              <div
                key={file.key}
                className={`row no-cost${selectedFile?.key === file.key ? ' selected' : ''}`}
                onClick={() => setSelectedFile(selectedFile?.key === file.key ? null : file)}
                style={{ cursor: 'default' }}
              >
                <span className={`cb${selectedFile?.key === file.key ? ' on' : ''}`} />
                <div className={`ico ${getFileType(file.name)}`}>{I.file({ size: 13 })}</div>
                <div className="fname"><span className="name">{file.name}</span></div>
                <div className="col-mono" style={{ textAlign: 'right' }}>{formatBytes(file.size)}</div>
                <div className="col-mute" style={{ textAlign: 'right' }}>
                  {new Date(file.modified).toLocaleDateString()}
                </div>
                <div className="row-actions">
                  <button onClick={e => { e.stopPropagation(); handleDownload(file); }} title="Download" style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--fg-2)', padding: '4px' }}>
                    {I.download({ size: 14 })}
                  </button>
                  <button onClick={e => { e.stopPropagation(); handleDelete(file.key); }} title="Delete" style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--fg-2)', padding: '4px' }}>
                    {I.trash({ size: 14 })}
                  </button>
                </div>
              </div>
            ))}

            {nextToken && (
              <div style={{ padding: '16px', textAlign: 'center' }}>
                <button className="btn" onClick={loadMore} disabled={loadingMore}>
                  {loadingMore ? 'Loading…' : 'Load more'}
                </button>
              </div>
            )}

            {files.length === 0 && folders.length === 0 && !nextToken && (
              <div style={{ padding: '48px', textAlign: 'center', color: 'var(--fg-2)' }}>
                <div style={{ marginBottom: '8px' }}>{I.bucket({ size: 32 })}</div>
                <div style={{ fontWeight: 500, marginBottom: '4px', color: 'var(--fg-1)' }}>Empty bucket</div>
                <div style={{ fontSize: '12px' }}>Upload files or create a folder to get started</div>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Detail rail */}
      {showRail && (
        <DetailRail
          file={selectedFile}
          prefix={prefix}
          onClose={() => setSelectedFile(null)}
          onDelete={handleDelete}
          token={token}
        />
      )}

      {/* New folder modal */}
      {showNewFolder && (
        <NewFolderModal
          prefix={prefix}
          onConfirm={handleMkdir}
          onCancel={() => setShowNewFolder(false)}
        />
      )}
    </div>
  );
}
