import { hostedUiPath } from '@/lib/hosted';
/**
 * ProjectTab — interactive file browser for a session's project directory.
 * Features: tree navigation, file tabs, fuzzy search, content search, new file/folder.
 */
import { lazy, Suspense, useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import * as XLSX from 'xlsx';
import DOMPurify from 'dompurify';
import 'highlight.js/styles/github-dark-dimmed.css';
import FileTree, { type FileTreeHandle } from './FileTree';
import FileSelectionBar from './FileSelectionBar';
import TrashPanel from './TrashPanel';
import { trashFiles, TRASH_MODAL_ID } from '@/lib/fileOpsApi';
import ContentSearchModal from './ContentSearchModal';
import FindInFileBar, { highlightFindMatches } from './FindInFileBar';
import TexViewer from './TexViewer';
import { useFileReadingPosition } from '@/hooks/useFileReadingPosition';
import { readingKey, pdfReadingKey, readPositionValue, writePositionValue } from '@/lib/fileReadingPosition';
const PdfViewer = lazy(() => import('./PdfViewer'));
import { useNavigate } from 'react-router';
import { useIsMobile } from '@/lib/platform';
import { useUiStore } from '@/stores/uiStore';
import { findByUuid, listFavoritedByFile } from '@/lib/translationLog';
import { setProjectEditing } from '@/lib/projectEditGuard';
import { makeSavedSelectionsPlugin, type SavedSelectionTerm } from '@/lib/rehypeSavedSelections';
import { scrollIntoContainer } from '@/lib/scrollWithinContainer';
import { extractHeadings, headingSlug, childrenToText } from '@/lib/markdownHeadings';
import {
  DEFAULT_VIEW,
  PAN_STEP,
  PERSIST_DEBOUNCE_MS,
  ZOOM_MAX,
  ZOOM_MIN,
  clampPan,
  fitToScreenRatio,
  imageViewKey,
  parseView,
  serializeView,
  shouldAutoFitOnOpen,
  zoomAroundCursor,
  zoomInStep,
  zoomOutStep,
  type ImageView,
} from './imageViewport';
import { FileChangedError, getFileSystemProvider } from '@/lib/fileSystemProvider';
import { downloadFile, downloadFolder } from '@/lib/fileDownload';
import { normalizeForSearch } from '@/lib/searchNormalize';
import { showToast } from '@/components/ui/ToastContainer';
import { resolveMarkdownLink } from '@/lib/markdownLinkTarget';
import FileTypeIcon from '@/components/ui/FileTypeIcon';
import Tooltip from '@/components/ui/Tooltip';
import { tooltips } from '@/lib/tooltips';
import SelectionPopup from '@/components/translate/SelectionPopup';
import { useSelectionPopup } from '@/hooks/useSelectionPopup';
import { IS_LITE } from '@/lib/edition';
import { extractDomSelection } from '@/lib/selectionExtractors';
import { useSettingsStore } from '@/stores/settingsStore';
import styles from '@/styles/modules/ProjectTab.module.css';
import UploadQueue from './UploadQueue';
import { useUploadQueueStore } from '@/stores/uploadQueueStore';
import { collectDropped, joinRel } from '@/lib/droppedFiles';
import { handleWebLinkClick } from '@/lib/browserUrl';

interface ProjectTabProps {
  projectPath: string;
  initialPath?: string;
  /** True if initialPath points to a file (restore file view on mount) */
  initialIsFile?: boolean;
  /** Load the initialPath file on mount even when saved tabs exist (it is
   *  added to them). The detached Project window uses it to open the file the
   *  docked tab was showing. */
  preferInitialFile?: boolean;
  /** When set, programmatically navigates to this file path */
  navigateToFile?: string | null;
  /** Unique ID used to persist file tabs across remounts (e.g. sub-tab id) */
  persistId?: string;
  onOpenBrowserTab?: (projectPath: string, currentDir: string, isFile?: boolean) => void;
  onPathChange?: (currentPath: string, isFile: boolean) => void;
  /** Originating session id — required to enable select-to-translate / translate-file
   *  forking. When omitted (e.g. standalone Project Browser route) those features are
   *  hidden. */
  originSessionId?: string;
}

interface DirEntry {
  name: string;
  type: 'dir' | 'file';
  size?: number;
  mtime?: string;
}

interface ExcelSheet {
  name: string;
  data: string[][];
}

interface FileContent {
  /** When it was last changed, as read (Dec 16 2026): sent back on save to catch a change since. */
  mtimeMs?: number;
  path: string;
  content?: string;
  ext?: string;
  size: number;
  name: string;
  binary?: boolean;
  streamable?: boolean;
  /** Blob object URL for streamable files (PDF, etc.) */
  blobUrl?: string;
  /** Parsed Excel sheets */
  sheets?: ExcelSheet[];
  /** Rendered HTML for Word documents (.docx), converted in-browser via mammoth */
  docHtml?: string;
  /** Reason a Word document could not be rendered (e.g. legacy .doc) */
  docError?: string;
}

interface FileTab {
  path: string;
  name: string;
}

interface SearchResult {
  path: string;
  name: string;
  type: 'dir' | 'file';
}

/**
 * How many files keep their decoded content cached per project tab. Sized to
 * cover a realistic set of open tabs while bounding what one tab can retain.
 */
const MAX_CACHED_FILES = 12;

function formatSize(bytes?: number): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico', 'avif']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'ogg', 'mov']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'flac', 'aac', 'm4a']);
const WORD_EXTS = new Set(['docx', 'doc']);
function isImageExt(ext?: string): boolean { return IMAGE_EXTS.has((ext ?? '').toLowerCase()); }
function isVideoExt(ext?: string): boolean { return VIDEO_EXTS.has((ext ?? '').toLowerCase()); }
function isAudioExt(ext?: string): boolean { return AUDIO_EXTS.has((ext ?? '').toLowerCase()); }
function isWordExt(ext?: string): boolean { return WORD_EXTS.has((ext ?? '').toLowerCase()); }

/** Detect language from file path for code block highlighting. */
function langFromPath(path: string): string | undefined {
  const ext = path.split('.').pop()?.toLowerCase();
  const map: Record<string, string> = {
    ts: 'typescript', tsx: 'typescript', js: 'javascript', jsx: 'javascript',
    py: 'python', go: 'go', rs: 'rust', java: 'java', rb: 'ruby',
    sh: 'bash', bash: 'bash', zsh: 'bash', css: 'css', scss: 'scss',
    html: 'html', json: 'json', yaml: 'yaml', yml: 'yaml', toml: 'toml',
    sql: 'sql', graphql: 'graphql', xml: 'xml', swift: 'swift', kt: 'kotlin',
    c: 'c', cpp: 'cpp', h: 'c', hpp: 'cpp', cs: 'csharp',
  };
  return ext ? map[ext] : undefined;
}

// ---- Inline SVG Icons ----

function IconSearch() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="7" cy="7" r="5" />
      <line x1="11" y1="11" x2="14.5" y2="14.5" />
    </svg>
  );
}
function IconContentSearch() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="6" cy="6" r="4" />
      <line x1="9" y1="9" x2="13" y2="13" />
      <line x1="3" y1="5" x2="9" y2="5" />
      <line x1="3" y1="7" x2="8" y2="7" />
    </svg>
  );
}
function IconFindInFile() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="2" y="1" width="10" height="14" rx="1" />
      <circle cx="11" cy="11" r="3.5" />
      <line x1="13.5" y1="13.5" x2="15" y2="15" />
    </svg>
  );
}
function IconNewFile() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M3 1h6l4 4v10H3V1z" />
      <line x1="8" y1="7" x2="8" y2="13" />
      <line x1="5" y1="10" x2="11" y2="10" />
    </svg>
  );
}
function IconNewFolder() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M1 3h5l2 2h7v9H1V3z" />
      <line x1="8" y1="8" x2="8" y2="12" />
      <line x1="6" y1="10" x2="10" y2="10" />
    </svg>
  );
}
function IconTrashBin() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.8 6.5v5M9.2 6.5v5" />
    </svg>
  );
}

function IconUpload() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M8 11V2.5M4.5 6L8 2.5 11.5 6" />
      <path d="M2 11v2.5h12V11" />
    </svg>
  );
}
function IconOpenProjectView() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="1" y="2" width="14" height="12" rx="1.5" />
      <line x1="1" y1="5.5" x2="15" y2="5.5" />
      <line x1="5.5" y1="5.5" x2="5.5" y2="14" />
    </svg>
  );
}
function IconCopy() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="5" y="5" width="9" height="9" rx="1" />
      <path d="M3 11V3a1 1 0 0 1 1-1h7" />
    </svg>
  );
}
function IconDownload() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M8 2v8" />
      <path d="M4.5 6.5L8 10l3.5-3.5" />
      <path d="M2.5 12v1.5h11V12" />
    </svg>
  );
}
function IconRevealInFinder() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <path d="M2 3h12a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M1 6h14" />
      <path d="M5 1v2" />
      <path d="M8 10l2-2-2-2" />
      <line x1="5" y1="10" x2="10" y2="10" />
    </svg>
  );
}
function IconClose() {
  return (
    <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5">
      <line x1="2" y1="2" x2="8" y2="8" />
      <line x1="8" y1="2" x2="2" y2="8" />
    </svg>
  );
}
function IconFormat() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <line x1="2" y1="3" x2="14" y2="3" />
      <line x1="5" y1="6.5" x2="14" y2="6.5" />
      <line x1="5" y1="10" x2="14" y2="10" />
      <line x1="2" y1="13.5" x2="11" y2="13.5" />
      <polyline points="2 5.5 3.5 7 2 8.5" />
    </svg>
  );
}

function IconOutline() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <line x1="2" y1="3" x2="10" y2="3" />
      <line x1="4" y1="6.5" x2="13" y2="6.5" />
      <line x1="4" y1="10" x2="11" y2="10" />
      <line x1="2" y1="13.5" x2="9" y2="13.5" />
    </svg>
  );
}

function IconEdit() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M11.5 2.5l2 2L6 12l-3 1 1-3 7.5-7.5z" />
    </svg>
  );
}

function IconFullscreen() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <polyline points="1 5 1 1 5 1" />
      <polyline points="11 1 15 1 15 5" />
      <polyline points="15 11 15 15 11 15" />
      <polyline points="5 15 1 15 1 11" />
    </svg>
  );
}

function IconWordWrap() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
      <line x1="2" y1="3" x2="14" y2="3" />
      <line x1="2" y1="8" x2="11" y2="8" />
      <path d="M11 6v0a2.5 2.5 0 0 1 0 5h-2" strokeLinecap="round" />
      <polyline points="10.5 9.5 9 11 10.5 12.5" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="2" y1="13" x2="7" y2="13" />
    </svg>
  );
}

/** Threshold: files with more lines than this use virtualised rendering. */
const VIRTUALIZE_THRESHOLD = 10_000;
/** Fixed line height (px) used for virtual scroll math — 12px font * 1.6 line-height. */
const LINE_HEIGHT_PX = 20;
/** Extra lines rendered above/below the visible viewport. */
const OVERSCAN = 30;

/** Excel spreadsheet viewer — renders parsed sheets as tables. */
function ExcelViewer({ sheets, positionKey }: { sheets: ExcelSheet[]; positionKey: string }) {
  const [activeSheet, setActiveSheet] = useState(() => {
    const saved = Number(readPositionValue(`${positionKey}:sheet`));
    return Number.isInteger(saved) && saved >= 0 && saved < sheets.length ? saved : 0;
  });
  const tableRef = useRef<HTMLDivElement>(null);
  const saveSheet = useFileReadingPosition(tableRef, `${positionKey}:sheet:${activeSheet}`);
  const sheet = sheets[activeSheet];

  // Find max column count across all rows — sheet_to_json omits trailing empty
  // cells, so rows can have different lengths. Pad to the widest row to keep
  // columns aligned and cell borders consistent.
  const colCount = useMemo(
    () => sheet?.data.reduce((max, row) => Math.max(max, row.length), 0) ?? 0,
    [sheet?.data],
  );

  if (!sheet) return null;
  return (
    <div className={styles.excelViewer}>
      {sheets.length > 1 && (
        <div className={styles.excelSheetTabs}>
          {sheets.map((s, i) => (
            <button
              key={i}
              className={`${styles.excelSheetTab}${i === activeSheet ? ` ${styles.excelSheetTabActive}` : ''}`}
              onClick={() => { saveSheet(); writePositionValue(`${positionKey}:sheet`, String(i)); setActiveSheet(i); }}
              type="button"
            >
              {s.name}
            </button>
          ))}
        </div>
      )}
      <div ref={tableRef} className={styles.excelTableWrap}>
        <table className={styles.excelTable}>
          {sheet.data.length > 0 && (
            <thead>
              <tr>
                <th className={styles.excelRowNum}>#</th>
                {Array.from({ length: colCount }, (_, ci) => (
                  <th key={ci}>{sheet.data[0][ci] ?? ''}</th>
                ))}
              </tr>
            </thead>
          )}
          <tbody>
            {sheet.data.slice(1).map((row, ri) => (
              <tr key={ri}>
                <td className={styles.excelRowNum}>{ri + 2}</td>
                {Array.from({ length: colCount }, (_, ci) => (
                  <td key={ci}>{row[ci] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Word document viewer — renders mammoth-converted HTML (sanitized before injection). */
function WordViewer({ html, error, positionKey }: { html?: string; error?: string; positionKey: string }) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useFileReadingPosition(scrollRef, positionKey, !!html && !error);
  const clean = useMemo(
    () => (html ? DOMPurify.sanitize(html, { USE_PROFILES: { html: true } }) : ''),
    [html],
  );
  if (error) return <div className={styles.empty}>{error}</div>;
  if (!clean) return <div className={styles.empty}>Empty document</div>;
  return (
    <div ref={scrollRef} className={styles.wordViewer}>
      <div className={styles.wordDoc} dangerouslySetInnerHTML={{ __html: clean }} />
    </div>
  );
}

/** Resume media at its saved playback position, without auto-playing on return. */
function MediaViewer({ file, positionKey }: { file: FileContent; positionKey: string }) {
  const save = (el: HTMLMediaElement) => {
    if (el.readyState > 0 && Number.isFinite(el.currentTime)) writePositionValue(`${positionKey}:time`, String(el.currentTime));
  };
  const restore = (el: HTMLMediaElement) => {
    const time = Number(readPositionValue(`${positionKey}:time`));
    if (Number.isFinite(time) && time >= 0) el.currentTime = Number.isFinite(el.duration) ? Math.min(time, el.duration) : time;
  };
  const props = {
    src: file.blobUrl, controls: true, preload: 'metadata' as const,
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => restore(e.currentTarget),
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => save(e.currentTarget),
    onSeeked: (e: React.SyntheticEvent<HTMLMediaElement>) => save(e.currentTarget),
    onPause: (e: React.SyntheticEvent<HTMLMediaElement>) => save(e.currentTarget),
  };
  return <div className={styles.mediaViewer}>
    {isVideoExt(file.ext) ? <video {...props} className={styles.mediaVideo} /> : <audio {...props} className={styles.mediaAudio} />}
    <div className={styles.mediaInfo}>{file.name} — {formatSize(file.size)}</div>
  </div>;
}

/** Virtualised code viewer for very large files. */
function VirtualCodeViewer({
  content,
  wordWrap,
  scrollKey,
  findTerm: vFindTerm,
  findCaseSensitive: vFindCase,
  scrollToLine,
  activeMatch,
}: {
  content: string;
  filePath: string;
  wordWrap: boolean;
  scrollKey?: string;
  findTerm?: string;
  findCaseSensitive?: boolean;
  scrollToLine?: { line: number; key: number } | null;
  activeMatch?: { line: number; col: number } | null;
}) {
  const lines = useMemo(() => content.split('\n'), [content]);
  const containerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewHeight, setViewHeight] = useState(600);
  const savePosition = useFileReadingPosition(containerRef, scrollKey, true, setScrollTop);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    // Observe container resize to keep viewHeight accurate
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setViewHeight(entry.contentRect.height);
    });
    ro.observe(el);
    setViewHeight(el.clientHeight);
    return () => ro.disconnect();
  }, []);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
  }, []);

  // Programmatic scroll-to-line for find-in-file (element may not be in DOM due to virtualization)
  useEffect(() => {
    if (!scrollToLine || !containerRef.current) return;
    const target = (scrollToLine.line - 1) * LINE_HEIGHT_PX;
    const center = target - containerRef.current.clientHeight / 2;
    containerRef.current.scrollTop = Math.max(0, center);
    setScrollTop(containerRef.current.scrollTop);
    savePosition();
  }, [scrollToLine, savePosition]);

  const totalHeight = lines.length * LINE_HEIGHT_PX;
  const startIdx = Math.max(0, Math.floor(scrollTop / LINE_HEIGHT_PX) - OVERSCAN);
  const endIdx = Math.min(lines.length, Math.ceil((scrollTop + viewHeight) / LINE_HEIGHT_PX) + OVERSCAN);

  return (
    <div
      ref={containerRef}
      className={`${styles.codeLines}${wordWrap ? ` ${styles.codeLinesWrap}` : ''}`}
      onScroll={handleScroll}
    >
      <div style={{ height: totalHeight, position: 'relative' }}>
        {Array.from({ length: endIdx - startIdx }, (_, offset) => {
          const i = startIdx + offset;
          const lineNum = i + 1;
          return (
            <div
              key={i}
              id={`fv-line-${lineNum}`}
              className={styles.codeLine}
              style={{ position: 'absolute', top: i * LINE_HEIGHT_PX, left: 0, right: 0, height: LINE_HEIGHT_PX }}
            >
              <span className={styles.lineNum}>{lineNum}</span>
              <span className={styles.lineText}>
                {vFindTerm
                  ? highlightFindMatches(lines[i], vFindTerm, vFindCase ?? false, activeMatch ?? undefined, lineNum)
                  : (lines[i] || '\u00A0')}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Basic XML pretty-printer: normalises whitespace and re-indents. */
function formatXml(xml: string): string {
  let pad = 0;
  const lines: string[] = [];
  xml
    .replace(/>\s*</g, '>\n<')
    .split('\n')
    .forEach((raw) => {
      const line = raw.trim();
      if (!line) return;
      const isClose = /^<\/[^>]+>/.test(line);
      const isSelfClose = /\/>$/.test(line) || /^<\?/.test(line) || /^<!/.test(line);
      const inlineClose = !isClose && !isSelfClose && line.includes('</');
      if (isClose) pad = Math.max(0, pad - 1);
      lines.push('  '.repeat(pad) + line);
      if (!isClose && !isSelfClose && !inlineClose && /^<[^?!/]/.test(line)) pad++;
    });
  return lines.join('\n');
}

// ---- Search Overlay ----

function SearchOverlay({
  projectPath,
  onSelect,
  onClose,
}: {
  projectPath: string;
  onSelect: (result: SearchResult) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [loading, setLoading] = useState(false);
  const [indexing, setIndexing] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout>>(undefined);
  const abortRef = useRef<AbortController | undefined>(undefined);

  const searchProvider = useMemo(() => getFileSystemProvider(), []);

  useEffect(() => {
    inputRef.current?.focus();
    // Invalidate stale cache then preload fresh index
    searchProvider.invalidateSearchCache(projectPath)
      .then(() => searchProvider.searchFiles(projectPath, '__preload__'))
      .catch(() => {});
  }, [projectPath, searchProvider]);

  useEffect(() => {
    if (!query.trim()) { setResults([]); setLoading(false); return; }

    // Cancel any in-flight request
    abortRef.current?.abort();
    clearTimeout(debounceRef.current);

    setLoading(true);

    let cancelled = false;
    const doSearch = async (retryCount = 0) => {
      try {
        const data = await searchProvider.searchFiles(projectPath, query.trim());
        if (cancelled) return;
        setResults(data.results || []);
        setSelectedIdx(0);
        setIndexing(!!data.indexing);
        if (data.indexing && retryCount < 5) {
          debounceRef.current = setTimeout(() => doSearch(retryCount + 1), 300);
          return;
        }
      } catch {
        // ignore
      }
      if (!cancelled) setLoading(false);
    };

    debounceRef.current = setTimeout(() => doSearch(), 80);

    return () => {
      clearTimeout(debounceRef.current);
      cancelled = true;
    };
  }, [query, projectPath, searchProvider]);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') { onClose(); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); setSelectedIdx(i => Math.min(i + 1, results.length - 1)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); setSelectedIdx(i => Math.max(i - 1, 0)); return; }
    if (e.key === 'Enter' && results[selectedIdx]) { onSelect(results[selectedIdx]); return; }
  }, [results, selectedIdx, onSelect, onClose]);

  return (
    <div className={styles.searchOverlay} onClick={onClose}>
      <div className={styles.searchModal} onClick={e => e.stopPropagation()}>
        <input
          ref={inputRef}
          className={styles.searchInput}
          value={query}
          onChange={e => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search files by name..."
          spellCheck={false}
        />
        <div className={styles.searchResults}>
          {loading && results.length === 0 && (
            <div className={styles.searchHint}>{indexing ? 'Indexing project files...' : 'Searching...'}</div>
          )}
          {!loading && query && results.length === 0 && (
            <div className={styles.searchHint}>No matches</div>
          )}
          {results.map((r, i) => (
            <button
              key={r.path}
              className={`${styles.searchItem} ${i === selectedIdx ? styles.searchItemActive : ''}`}
              onClick={() => onSelect(r)}
              onMouseEnter={() => setSelectedIdx(i)}
            >
              <FileTypeIcon name={r.name} isDir={r.type === 'dir'} className={styles.fileIcon} />
              <span className={styles.searchName}>{r.name}</span>
              <span className={styles.searchPath}>{r.path}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

// ---- Inline Input (for new file / folder) ----

function InlineInput({
  placeholder,
  onSubmit,
  onCancel,
}: {
  placeholder: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onCancel();
    if (e.key === 'Enter' && value.trim()) onSubmit(value.trim());
  }, [value, onSubmit, onCancel]);

  return (
    <div className={styles.inlineInput}>
      <input
        ref={inputRef}
        className={styles.inlineInputField}
        value={value}
        onChange={e => setValue(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={onCancel}
        placeholder={placeholder}
        spellCheck={false}
      />
    </div>
  );
}

// ---- Image Viewer subcomponent ----

interface ImageViewerProps {
  src: string;
  alt: string;
  filePath: string;
  /** Optional subtitle line shown below the image (e.g. "foo.png — 123 KB") */
  caption?: string;
  /**
   * Rendered inside the fullscreen modal rather than inline in the file pane.
   * The two surfaces have very different space budgets, so this drives both
   * the CSS scoping and the auto-fit-on-open below. Without it, every constant
   * in here is sized for the inline pane and simply inherited by fullscreen,
   * which is what left a dead band around the image there.
   */
  fullscreen?: boolean;
}

/**
 * Image viewer with zoom, pan (drag), keyboard shortcuts, fit-to-screen, and
 * per-path persistence (localStorage). Shared between the inline and
 * fullscreen viewers.
 */
function ImageViewer({ src, alt, filePath, caption, fullscreen }: ImageViewerProps) {
  // Restore persisted view on mount. The parent re-mounts this component via
  // `key={file.path}` when the file changes, so the lazy initializer fires
  // exactly once per file — no follow-up "reset on path change" effect needed.
  // Read localStorage exactly once, into plain state rather than a ref: the
  // lazy initializer runs during RENDER, and writing a ref there is the React
  // anti-pattern the compiler lint flags (`react-hooks/refs`). Keeping both
  // facts in one snapshot also means the "was anything persisted?" answer can
  // never drift from the view it describes.
  const [initialView] = useState(() => {
    try {
      const restored = parseView(localStorage.getItem(imageViewKey(filePath)));
      return { view: restored ?? { ...DEFAULT_VIEW }, hadPersisted: restored !== null };
    } catch {
      return { view: { ...DEFAULT_VIEW }, hadPersisted: false };
    }
  });
  const [view, setView] = useState<ImageView>(initialView.view);
  const [isDragging, setIsDragging] = useState(false);
  const [isWheeling, setIsWheeling] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const naturalSizeRef = useRef<{ w: number; h: number } | null>(null);
  const isDraggingRef = useRef(false);
  const dragStartRef = useRef<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const wheelTimerRef = useRef<number | null>(null);

  // Persist view with a 200ms debounce so pan doesn't spam localStorage.
  useEffect(() => {
    const handle = setTimeout(() => {
      try {
        localStorage.setItem(imageViewKey(filePath), serializeView(view));
      } catch { /* quota or disabled storage — ignore */ }
    }, PERSIST_DEBOUNCE_MS);
    return () => {
      clearTimeout(handle);
      try { localStorage.setItem(imageViewKey(filePath), serializeView(view)); } catch { /* storage unavailable */ }
    };
  }, [view, filePath]);

  useEffect(() => () => {
    if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
  }, []);

  // Helper: current container size
  const getContainerSize = useCallback((): { w: number; h: number } => {
    const el = containerRef.current;
    if (!el) return { w: 0, h: 0 };
    return { w: el.clientWidth, h: el.clientHeight };
  }, []);

  const zoomIn = useCallback(() => {
    setView((v) => {
      const nextZoom = zoomInStep(v.zoom);
      if (nextZoom === v.zoom) return v;
      const { w, h } = getContainerSize();
      const { panX, panY } = clampPan(v.panX, v.panY, nextZoom, w, h);
      return { zoom: nextZoom, panX, panY };
    });
  }, [getContainerSize]);

  const zoomOut = useCallback(() => {
    setView((v) => {
      const nextZoom = zoomOutStep(v.zoom);
      if (nextZoom === v.zoom) return v;
      const { w, h } = getContainerSize();
      const { panX, panY } = clampPan(v.panX, v.panY, nextZoom, w, h);
      return { zoom: nextZoom, panX, panY };
    });
  }, [getContainerSize]);

  const zoomReset = useCallback(() => setView({ ...DEFAULT_VIEW }), []);

  const fitToScreen = useCallback(() => {
    const natural = naturalSizeRef.current;
    if (!natural) return;
    const { w, h } = getContainerSize();
    const ratio = fitToScreenRatio(w, h, natural.w, natural.h);
    setView({ zoom: ratio, panX: 0, panY: 0 });
  }, [getContainerSize]);

  // Wheel: Ctrl/Meta+wheel always zooms; plain wheel zooms when container has focus.
  // Multiplicative scaling keeps the zoom rate proportional to the current zoom,
  // so the image zooms smoothly at any level (e.g. moving 100→200% feels the same
  // as 200→400%, instead of snapping in linear chunks above 100%).
  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    const isFocused = document.activeElement === containerRef.current;
    const wantsZoom = e.ctrlKey || e.metaKey || isFocused;
    if (!wantsZoom) return;
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cursorX = e.clientX - rect.left;
    const cursorY = e.clientY - rect.top;
    const factor = Math.exp(-e.deltaY * 0.001);
    setIsWheeling(true);
    if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
    wheelTimerRef.current = window.setTimeout(() => setIsWheeling(false), 140);
    setView((v) => zoomAroundCursor(v, v.zoom * factor, cursorX, cursorY, rect.width, rect.height));
  }, []);

  // Drag-to-pan (only when zoomed in)
  const handleMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (view.zoom <= 1) return;
    e.preventDefault();
    isDraggingRef.current = true;
    dragStartRef.current = { x: e.clientX, y: e.clientY, panX: view.panX, panY: view.panY };
    setIsDragging(true);
  }, [view.zoom, view.panX, view.panY]);

  // Window-level mousemove/mouseup while dragging
  useEffect(() => {
    if (!isDragging) return;
    const handleMove = (e: MouseEvent): void => {
      const start = dragStartRef.current;
      if (!start) return;
      const dx = e.clientX - start.x;
      const dy = e.clientY - start.y;
      setView((v) => {
        const { w, h } = getContainerSize();
        const { panX, panY } = clampPan(start.panX + dx, start.panY + dy, v.zoom, w, h);
        return { ...v, panX, panY };
      });
    };
    const handleUp = (): void => {
      isDraggingRef.current = false;
      dragStartRef.current = null;
      setIsDragging(false);
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [isDragging, getContainerSize]);

  // Keyboard shortcuts (attached to the container)
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLDivElement>) => {
    switch (e.key) {
      case '+':
      case '=':
        e.preventDefault();
        zoomIn();
        break;
      case '-':
      case '_':
        e.preventDefault();
        zoomOut();
        break;
      case '0':
        e.preventDefault();
        zoomReset();
        break;
      case 'f':
      case 'F':
        e.preventDefault();
        fitToScreen();
        break;
      case 'ArrowLeft':
        if (view.zoom > 1) {
          e.preventDefault();
          setView((v) => {
            const { w, h } = getContainerSize();
            const { panX, panY } = clampPan(v.panX + PAN_STEP, v.panY, v.zoom, w, h);
            return { ...v, panX, panY };
          });
        }
        break;
      case 'ArrowRight':
        if (view.zoom > 1) {
          e.preventDefault();
          setView((v) => {
            const { w, h } = getContainerSize();
            const { panX, panY } = clampPan(v.panX - PAN_STEP, v.panY, v.zoom, w, h);
            return { ...v, panX, panY };
          });
        }
        break;
      case 'ArrowUp':
        if (view.zoom > 1) {
          e.preventDefault();
          setView((v) => {
            const { w, h } = getContainerSize();
            const { panX, panY } = clampPan(v.panX, v.panY + PAN_STEP, v.zoom, w, h);
            return { ...v, panX, panY };
          });
        }
        break;
      case 'ArrowDown':
        if (view.zoom > 1) {
          e.preventDefault();
          setView((v) => {
            const { w, h } = getContainerSize();
            const { panX, panY } = clampPan(v.panX, v.panY - PAN_STEP, v.zoom, w, h);
            return { ...v, panX, panY };
          });
        }
        break;
    }
  }, [zoomIn, zoomOut, zoomReset, fitToScreen, view.zoom, getContainerSize]);

  const handleDoubleClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    setView({ ...DEFAULT_VIEW });
  }, []);

  const handleImgLoad = useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    naturalSizeRef.current = { w: img.naturalWidth, h: img.naturalHeight };
    // Fullscreen opens fitted — the point of going fullscreen is to use the
    // screen. Only when nothing was persisted for this file, so a deliberate
    // zoom/pan the user set earlier is never silently thrown away.
    if (shouldAutoFitOnOpen(!!fullscreen, initialView.hadPersisted)) {
      const { w, h } = getContainerSize();
      const ratio = fitToScreenRatio(w, h, img.naturalWidth, img.naturalHeight);
      setView({ zoom: ratio, panX: 0, panY: 0 });
    }
  }, [fullscreen, getContainerSize, initialView.hadPersisted]);

  const containerStyle: React.CSSProperties = {
    cursor: isDragging ? 'grabbing' : view.zoom > 1 ? 'grab' : 'default',
    userSelect: isDragging ? 'none' : undefined,
  };

  // NOTE: the CSS max-width/max-height caps are deliberately left in place at
  // every zoom level. They used to be flipped to `none` once zoom > 1, which
  // silently changed what the zoom number MEANT: at or below 100% it was a
  // fraction of the fitted size, above it a multiple of the image's natural
  // pixels. A large image therefore jumped from "fitted" straight to
  // "natural × 1.25" on the first zoom-in click, and a small one could read
  // 200% while still occupying a third of the screen. Keeping the caps on
  // gives one baseline — scale() always multiplies the fitted size — and it
  // also keeps the img's LAYOUT box constant, which is what clampPan's
  // container-relative maths already assumes.
  const imageStyle: React.CSSProperties = {
    transform: `translate(${view.panX}px, ${view.panY}px) scale(${view.zoom})`,
    transformOrigin: 'center center',
  };

  return (
    <div className={`${styles.mediaViewer}${fullscreen ? ` ${styles.mediaViewerFullscreen}` : ''}`}>
      <div className={styles.imageZoomToolbar}>
        <Tooltip {...tooltips.projImageZoomOut}>
          <button className={styles.imageZoomBtn} onClick={zoomOut} aria-label={tooltips.projImageZoomOut.label} disabled={view.zoom <= ZOOM_MIN}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="7" cy="7" r="5.5" /><line x1="4" y1="7" x2="10" y2="7" /><line x1="11" y1="11" x2="14.5" y2="14.5" /></svg>
          </button>
        </Tooltip>
        <Tooltip {...tooltips.projImageZoomReset}>
          <button className={styles.imageZoomLevel} onClick={zoomReset} aria-label={tooltips.projImageZoomReset.label}>
            {Math.round(view.zoom * 100)}%
          </button>
        </Tooltip>
        <Tooltip {...tooltips.projImageFit}>
          <button className={styles.imageZoomBtn} onClick={fitToScreen} aria-label={tooltips.projImageFit.label}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeDasharray="2 2"><rect x="2.5" y="2.5" width="11" height="11" rx="1" /></svg>
          </button>
        </Tooltip>
        <Tooltip {...tooltips.projImageZoomIn}>
          <button className={styles.imageZoomBtn} onClick={zoomIn} aria-label={tooltips.projImageZoomIn.label} disabled={view.zoom >= ZOOM_MAX}>
            <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8"><circle cx="7" cy="7" r="5.5" /><line x1="4" y1="7" x2="10" y2="7" /><line x1="7" y1="4" x2="7" y2="10" /><line x1="11" y1="11" x2="14.5" y2="14.5" /></svg>
          </button>
        </Tooltip>
      </div>
      <div
        ref={containerRef}
        className={styles.imageZoomContainer}
        tabIndex={0}
        role="img"
        aria-label={alt}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onDoubleClick={handleDoubleClick}
        onKeyDown={handleKeyDown}
        style={containerStyle}
      >
        <img
          src={src}
          alt={alt}
          className={`${styles.mediaImage}${isDragging || isWheeling ? ` ${styles.mediaImageDragging}` : ''}`}
          draggable={false}
          onLoad={handleImgLoad}
          style={imageStyle}
        />
      </div>
      {caption && <div className={styles.mediaInfo}>{caption}</div>}
    </div>
  );
}

// ---- Main Component ----

export default function ProjectTab({ projectPath, initialPath, initialIsFile, preferInitialFile, navigateToFile, persistId, onOpenBrowserTab, onPathChange, originSessionId }: ProjectTabProps) {
  const [currentPath, setCurrentPath] = useState(initialPath || '/');
  const [currentPathIsFile, setCurrentPathIsFile] = useState(Boolean(initialPath && initialIsFile));
  const [entries, setEntries] = useState<DirEntry[]>([]);
  const [file, setFile] = useState<FileContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // File content cache — preserves content when switching between tabs, ordered
  // least- → most-recently-used (see cacheFile/touchCachedFile).
  const fileCacheRef = useRef(new Map<string, FileContent>());

  // Mirrors the on-screen file path so eviction never revokes a blob URL that a
  // live <iframe>/<img> is still pointing at.
  const activeFilePathRef = useRef<string | null>(null);
  useEffect(() => { activeFilePathRef.current = file?.path ?? null; }, [file?.path]);

  /** Mark a cached file most-recently-used without changing its contents. */
  const touchCachedFile = useCallback((path: string) => {
    const cache = fileCacheRef.current;
    const cached = cache.get(path);
    if (!cached) return;
    cache.delete(path);
    cache.set(path, cached);
  }, []);

  /**
   * Cache a loaded file, then evict least-recently-used entries past the cap.
   *
   * Entries hold the file's full decoded content — plus parsed Excel sheets,
   * mammoth-rendered Word HTML, and blob URLs for PDFs and images — so browsing
   * a repo for a while retained tens of MB per mounted tab with nothing to
   * reclaim it. Closing a tab already prunes its entry (handleTabClose); this
   * bounds the ones left open.
   */
  const cacheFile = useCallback((path: string, data: FileContent) => {
    const cache = fileCacheRef.current;
    cache.delete(path);
    cache.set(path, data);
    for (const candidate of Array.from(cache.keys())) {
      if (cache.size <= MAX_CACHED_FILES) break;
      // Never evict what was just loaded, nor what is currently rendered —
      // revoking either one's blob URL would blank the viewer.
      if (candidate === path || candidate === activeFilePathRef.current) continue;
      const evicted = cache.get(candidate);
      if (evicted?.blobUrl?.startsWith('blob:')) URL.revokeObjectURL(evicted.blobUrl);
      cache.delete(candidate);
    }
  }, []);

  // Clean up cached blob URLs on unmount
  useEffect(() => {
    const cache = fileCacheRef.current;
    return () => {
      cache.forEach((cached) => {
        if (cached.blobUrl?.startsWith('blob:')) URL.revokeObjectURL(cached.blobUrl);
      });
      cache.clear();
    };
  }, []);

  // Version counter: incremented by loadDir/loadFile so stale silentRefreshDir
  // responses don't overwrite entries from a navigation that completed first.
  const dirVersionRef = useRef(0);

  // Imperative handle to the file tree (collapse-all / refresh toolbar buttons).
  const fileTreeRef = useRef<FileTreeHandle>(null);

  // File tabs — persisted to localStorage when persistId is provided
  const fileTabsKey = persistId ? `agent-manager:file-tabs:${persistId}` : null;
  const [tabs, setTabs] = useState<FileTab[]>(() => {
    if (!fileTabsKey) return [];
    try {
      const raw = localStorage.getItem(fileTabsKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.tabs)) return parsed.tabs;
      }
    } catch { /* ignore */ }
    return [];
  });
  const [activeTabPath, setActiveTabPath] = useState<string | null>(() => {
    if (!fileTabsKey) return null;
    try {
      const raw = localStorage.getItem(fileTabsKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (typeof parsed.active === 'string') return parsed.active;
      }
    } catch { /* ignore */ }
    return null;
  });

  // Was anything saved before this mount? Read now: the effect below saves an empty list before the load
  // effect runs, which then took a new sub-tab for one whose files were all closed (Dec 15 2026).
  const [hadSavedTabs] = useState(() => {
    try { return fileTabsKey !== null && localStorage.getItem(fileTabsKey) !== null; } catch { return false; }
  });

  // Persist file tabs to localStorage
  useEffect(() => {
    if (!fileTabsKey) return;
    try {
      localStorage.setItem(fileTabsKey, JSON.stringify({ tabs, active: activeTabPath }));
    } catch { /* ignore */ }
  }, [tabs, activeTabPath, fileTabsKey]);

  // Overlays / inline modes
  const [showSearch, setShowSearch] = useState(false);
  const [showContentSearch, setShowContentSearch] = useState(false);
  const [showFindInFile, setShowFindInFile] = useState(false);
  const [findTerm, setFindTerm] = useState('');
  const [findCaseSensitive, setFindCaseSensitive] = useState(false);
  const [creatingFile, setCreatingFile] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);

  // File system provider (API or local)
  const provider = useMemo(() => getFileSystemProvider(), []);

  // New file editor
  const [editingNewFile, setEditingNewFile] = useState<string | null>(null);
  const [newFileContent, setNewFileContent] = useState('');

  // Split resize (markdown outline)
  const [splitRatio, setSplitRatio] = useState(0.5);
  const splitDragging = useRef(false);
  const splitContainerRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // VS Code-style tree panel width (persisted)
  const [treePanelWidth, setTreePanelWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('file-browser:tree-panel-width');
      if (saved) return Math.max(140, Math.min(600, Number(saved)));
    } catch { /* ignore */ }
    return 220;
  });
  const [treePanelCollapsed, setTreePanelCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('file-browser:tree-panel-collapsed') === 'true';
    } catch { return false; }
  });
  useEffect(() => {
    try {
      localStorage.setItem('file-browser:tree-panel-collapsed', String(treePanelCollapsed));
    } catch { /* ignore */ }
  }, [treePanelCollapsed]);

  // ---- Mobile file-tree slide-over -----------------------------------------
  // At <=480px the tree used to be `display: none` outright (an explicit
  // "collapse tree panel on small screens" rule), which left NO way to browse
  // or pick a file — the viewer's own empty state said "Select a file from the
  // tree to view" while pointing at UI that had been removed. The tree is now
  // an overlay instead: full-width when open (a 390px screen cannot host a
  // usable tree AND a usable viewer side by side), closed by default so the
  // content still gets the whole screen — which was the legitimate goal behind
  // hiding it in the first place.
  //
  // Deliberately its OWN state, not `treePanelCollapsed`: that one persists to
  // `file-browser:tree-panel-collapsed`, so reusing it would mean opening the
  // tree on a phone silently expands (or collapses) the desktop's sidebar on
  // its next load. This is ephemeral and per-mount by design.
  const [mobileTreeOpen, setMobileTreeOpen] = useState(false);

  // Collapse the whole file-viewer pane (tree + tabs + content) down to a thin
  // breadcrumb strip. Persisted per session via persistId so each session keeps
  // its own collapsed state across reloads.
  const paneCollapsedKey = persistId ? `agent-manager:project-collapsed:${persistId}` : null;
  const [paneCollapsed, setPaneCollapsed] = useState<boolean>(() => {
    if (!paneCollapsedKey) return false;
    try { return localStorage.getItem(paneCollapsedKey) === 'true'; } catch { return false; }
  });
  useEffect(() => {
    if (!paneCollapsedKey) return;
    try { localStorage.setItem(paneCollapsedKey, String(paneCollapsed)); } catch { /* ignore */ }
  }, [paneCollapsed, paneCollapsedKey]);
  const treePanelWidthRef = useRef(treePanelWidth);
  treePanelWidthRef.current = treePanelWidth;
  const treePanelRef = useRef<HTMLDivElement>(null);

  const pendingScrollLine = useRef<number | null>(null);

  // Fullscreen file viewer
  const [showFullscreen, setShowFullscreen] = useState(false);

  // Image viewer state is encapsulated inside the ImageViewer subcomponent —
  // each viewer (normal + fullscreen) gets its own instance keyed by file path,
  // which handles zoom, pan, keyboard shortcuts, fit-to-screen, and per-path
  // persistence via localStorage.

  // Close fullscreen on Escape
  useEffect(() => {
    if (!showFullscreen) return;
    const handler = (e: KeyboardEvent) => { if (e.key === 'Escape') setShowFullscreen(false); };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [showFullscreen]);

  // Markdown outline (side panel with draggable divider)
  const [showOutline, setShowOutline] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  // Markdown edit mode: shows a textarea instead of the rendered preview.
  const [mdEdit, setMdEdit] = useState(false);
  const [mdDraft, setMdDraft] = useState('');
  const [mdSaving, setMdSaving] = useState(false);
  // Dec 16 2026: the save was refused because the file changed on the computer since it was opened.
  const [saveConflict, setSaveConflict] = useState(false);
  const markdownRef = useRef<HTMLDivElement>(null);
  const markdownFsRef = useRef<HTMLDivElement>(null);
  const codeFsRef = useRef<HTMLDivElement>(null);
  const mdContainerRef = useRef<HTMLDivElement>(null);
  const codeViewerRef = useRef<HTMLDivElement>(null);

  // ---- Translation / explain (select-to-translate popup) ----
  const translationEnabled = useSettingsStore((s) => s.translationEnabled);
  const translationTrigger = useSettingsStore((s) => s.translationTrigger);
  const popupExtract = useCallback(
    (_e: { clientX: number; clientY: number }) => extractDomSelection(markdownRef.current),
    [],
  );
  const popupExtractFs = useCallback(
    (_e: { clientX: number; clientY: number }) => extractDomSelection(markdownFsRef.current),
    [],
  );
  const isMarkdownFile = file?.ext === 'md' || file?.ext === 'mdx';
  const popup = useSelectionPopup({
    enabled: translationEnabled && !!originSessionId && !mdEdit && !showFullscreen && isMarkdownFile,
    trigger: translationTrigger,
    containerRef: markdownRef,
    extract: popupExtract,
  });
  const popupFs = useSelectionPopup({
    enabled: translationEnabled && !!originSessionId && showFullscreen && isMarkdownFile,
    trigger: translationTrigger,
    containerRef: markdownFsRef,
    extract: popupExtractFs,
  });
  // Bumped after each successful Refresh so the scroll-restore effect re-fires
  // (file.path doesn't change on refresh, so we need a separate trigger).
  // Also used as part of <VirtualCodeViewer>'s React key to force a remount
  // on refresh — its own onMount restore then reads scrollTop from localStorage.
  const [refreshNonce, setRefreshNonce] = useState(0);

  const [outlineWidth, setOutlineWidth] = useState<number>(() => {
    try {
      const saved = localStorage.getItem('outline-panel-width');
      if (saved) return Math.max(120, Math.min(400, Number(saved)));
    } catch { /* ignore */ }
    return 180;
  });
  const outlineWidthRef = useRef(outlineWidth);
  outlineWidthRef.current = outlineWidth;

  const onOutlineDividerDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = outlineWidthRef.current;
    const containerWidth = mdContainerRef.current?.clientWidth ?? 800;
    const maxWidth = Math.min(400, Math.floor(containerWidth * 0.45));
    const onMove = (ev: MouseEvent) => {
      const newWidth = Math.max(120, Math.min(maxWidth, startWidth + (ev.clientX - startX)));
      setOutlineWidth(newWidth);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try { localStorage.setItem('outline-panel-width', String(outlineWidthRef.current)); } catch { /* ignore */ }
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, []);

  const loadDir = useCallback(async (relPath: string) => {
    // In VS Code layout, directory browsing is handled by the tree.
    // loadDir is only used for entries refresh — never show ENOTDIR errors.
    const version = ++dirVersionRef.current;
    setEditingNewFile(null);
    try {
      const data = await provider.listDir(projectPath, relPath, true);
      // Only apply if no newer navigation has started
      if (dirVersionRef.current !== version) return;
      setEntries(data.items);
      setCurrentPath(relPath);
      setCurrentPathIsFile(false);
      onPathChange?.(relPath, false);
    } catch {
      // Silently ignore — "Not a directory" and other errors are non-fatal
      // since the tree panel handles directory navigation
    }
  }, [projectPath, onPathChange, provider]);

  const loadFile = useCallback(async (relPath: string) => {
    ++dirVersionRef.current; // Invalidate any in-flight silentRefreshDir
    setLoading(true);
    setError(null);
    setEditingNewFile(null);
    try {
      const data: FileContent = await provider.readFile(projectPath, relPath);
      // For streamable files, fetch the raw bytes as a blob (or use direct URL for media)
      if (data.streamable && !data.blobUrl) {
        const ext = (data.ext ?? '').toLowerCase();
        const streamUrl = provider.streamUrl(projectPath, relPath);
        if (ext === 'xlsx' || ext === 'xls') {
          // Parse Excel in-browser
          const streamRes = await fetch(streamUrl);
          if (streamRes.ok) {
            const arrayBuffer = await streamRes.arrayBuffer();
            const workbook = XLSX.read(arrayBuffer, { type: 'array' });
            data.sheets = workbook.SheetNames.map((name) => ({
              name,
              data: XLSX.utils.sheet_to_json<string[]>(workbook.Sheets[name], { header: 1 }) as string[][],
            }));
          }
        } else if (isVideoExt(ext) || isAudioExt(ext) || ext === 'pdf') {
          // Handed to the viewer as a URL, never copied into a blob: a PDF
          // behind a blob: URL failed as "Unexpected server response (0)"
          // whenever that URL was no longer readable, and the error stuck.
          // pdf.js fetches it same-origin (cookie auth), as the phone does.
          data.blobUrl = streamUrl;
        } else if (isWordExt(ext)) {
          // Word docs are converted to HTML below — no blob needed
        } else if (streamUrl) {
          const streamRes = await fetch(streamUrl);
          if (streamRes.ok) {
            const blob = await streamRes.blob();
            data.blobUrl = URL.createObjectURL(blob);
          }
        }
      }
      // Word documents (.docx): convert to HTML in-browser via mammoth. Works for
      // both the API provider (stream URL) and the local provider (blob URL).
      if (isWordExt(data.ext) && !data.docHtml && !data.docError) {
        const lowerExt = (data.ext ?? '').toLowerCase();
        try {
          const srcUrl = data.blobUrl || provider.streamUrl(projectPath, relPath);
          const res = await fetch(srcUrl);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const arrayBuffer = await res.arrayBuffer();
          // Lazy-load mammoth (~620 KB) only when a Word doc is actually opened.
          const mammoth = (await import('mammoth/mammoth.browser')).default;
          const result = await mammoth.convertToHtml({ arrayBuffer });
          data.docHtml = result.value || '';
        } catch {
          data.docError = lowerExt === 'doc'
            ? 'Legacy .doc files can’t be previewed here — convert to .docx to view.'
            : 'Could not render this Word document.';
        }
      }
      // Cache the file content for instant tab switching
      cacheFile(relPath, data);
      setFile(data);
      setCurrentPath(relPath);
      setCurrentPathIsFile(true);
      onPathChange?.(relPath, true);

      // Add to tabs if not already open
      const name = relPath.split('/').pop() || relPath;
      setTabs(prev => {
        if (prev.some(t => t.path === relPath)) return prev;
        return [...prev, { path: relPath, name }];
      });
      setActiveTabPath(relPath);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [projectPath, onPathChange, provider, cacheFile]);

  // Load initial path on mount — restore persisted active file tab, or fall back to initialPath.
  // In VS Code layout, the tree handles directory browsing, so we never need to call loadDir on mount.
  useEffect(() => {
    if (!projectPath) return;
    // 0. The caller asked for this file explicitly — one loadFile only, since
    //    two in flight race (loadFile has no version guard).
    if (preferInitialFile && initialIsFile && initialPath) {
      loadFile(initialPath);
      return;
    }
    // 1. Restore persisted active file tab
    if (activeTabPath && tabs.some(t => t.path === activeTabPath)) {
      loadFile(activeTabPath);
      return;
    }
    // 2. If we have tabs but activeTabPath is stale/null, load the last tab
    if (tabs.length > 0) {
      const lastTab = tabs[tabs.length - 1];
      loadFile(lastTab.path);
      return;
    }
    // 3. initialPath is a file — but only if localStorage has no prior tab state.
    //    If the user previously closed all tabs, respect that choice.
    if (initialIsFile && initialPath && !hadSavedTabs) {
      loadFile(initialPath);
      return;
    }
    // 4. No file to restore — show welcome message; the tree handles dir browsing
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectPath]);

  // Navigate to file when triggered externally (e.g. clicked file path in terminal)
  useEffect(() => {
    if (navigateToFile && projectPath) {
      loadFile(navigateToFile);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigateToFile]);

  // After cross-file jump: scroll to the pending line once the new file renders
  useEffect(() => {
    if (pendingScrollLine.current !== null && file) {
      const line = pendingScrollLine.current;
      pendingScrollLine.current = null;
      requestAnimationFrame(() => {
        document.getElementById(`fv-line-${line}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }, [file]);

  const navigateUp = useCallback(() => {
    if (file || editingNewFile) {
      const parts = currentPath.split('/').filter(Boolean);
      parts.pop();
      loadDir('/' + parts.join('/'));
      return;
    }
    if (currentPath === '/') return;
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    loadDir('/' + parts.join('/'));
  }, [currentPath, file, editingNewFile, loadDir]);

  const handleEntryClick = useCallback((entry: DirEntry) => {
    const newPath = currentPath === '/'
      ? '/' + entry.name
      : currentPath + '/' + entry.name;
    if (entry.type === 'dir') {
      loadDir(newPath);
    } else {
      loadFile(newPath);
    }
  }, [currentPath, loadDir, loadFile]);

  const scrollKeyForPath = useCallback((path: string) => readingKey(projectPath, path), [projectPath]);
  const fileScrollKey = scrollKeyForPath(file?.path ?? currentPath);
  const inlineReady = !loading && !showFullscreen && !mdEdit && !paneCollapsed && !editingNewFile;
  const saveMarkdown = useFileReadingPosition(markdownRef, fileScrollKey, inlineReady);
  const saveCode = useFileReadingPosition(codeViewerRef, fileScrollKey, inlineReady);
  useFileReadingPosition(markdownFsRef, fileScrollKey, showFullscreen);
  useFileReadingPosition(codeFsRef, fileScrollKey, showFullscreen);
  const saveCurrentScroll = useCallback(() => { saveMarkdown(); saveCode(); }, [saveMarkdown, saveCode]);

  // Exit md edit mode whenever the open file changes.
  useEffect(() => { setMdEdit(false); }, [file?.path]);

  // Tab actions
  const handleTabClick = useCallback((tab: FileTab) => {
    // Save current scroll position before switching
    saveCurrentScroll();
    // Use cached content for instant tab switching
    const cached = fileCacheRef.current.get(tab.path);
    if (cached) {
      // Revisiting from cache still counts as use — without this the file on
      // screen could age out and have its blob URL revoked underneath it.
      touchCachedFile(tab.path);
      setFile(cached);
      setCurrentPath(tab.path);
      setCurrentPathIsFile(true);
      setActiveTabPath(tab.path);
      setError(null);
      setEditingNewFile(null);
      onPathChange?.(tab.path, true);
    } else {
      loadFile(tab.path);
    }
  }, [loadFile, onPathChange, saveCurrentScroll, touchCachedFile]);

  const handleTabClose = useCallback((tabPath: string, e: React.MouseEvent) => {
    e.stopPropagation();
    // Clean up cached content and blob URL
    const cached = fileCacheRef.current.get(tabPath);
    if (cached?.blobUrl?.startsWith('blob:')) URL.revokeObjectURL(cached.blobUrl);
    fileCacheRef.current.delete(tabPath);
    setTabs(prev => {
      const next = prev.filter(t => t.path !== tabPath);
      if (activeTabPath === tabPath) {
        if (next.length > 0) {
          const last = next[next.length - 1];
          // Use cache for the fallback tab too
          const fallback = fileCacheRef.current.get(last.path);
          if (fallback) {
            touchCachedFile(last.path);
            setFile(fallback);
            setCurrentPath(last.path);
            setCurrentPathIsFile(true);
            setActiveTabPath(last.path);
            onPathChange?.(last.path, true);
          } else {
            setActiveTabPath(last.path);
            loadFile(last.path);
          }
        } else {
          setActiveTabPath(null);
          setFile(null);
        }
      }
      return next;
    });
  }, [activeTabPath, loadFile, loadDir, onPathChange, touchCachedFile]);

  // Search select
  const handleSearchSelect = useCallback((result: SearchResult) => {
    setShowSearch(false);
    if (result.type === 'dir') {
      loadDir(result.path);
    } else {
      loadFile(result.path);
    }
  }, [loadDir, loadFile]);

  // Selection kind survives draft editing and is independent of the preview.
  const currentDirPath = useMemo(() => {
    if (currentPathIsFile) {
      const parts = currentPath.split('/').filter(Boolean);
      parts.pop();
      return '/' + parts.join('/');
    }
    return currentPath;
  }, [currentPath, currentPathIsFile]);

  // New file
  const handleNewFile = useCallback(async (name: string) => {
    setCreatingFile(false);
    const newPath = currentDirPath === '/' ? '/' + name : currentDirPath + '/' + name;
    setEditingNewFile(newPath);
    setNewFileContent('');
    setFile(null);
  }, [currentDirPath]);

  const handleSaveNewFile = useCallback(async () => {
    if (!editingNewFile) return;
    try {
      await provider.writeFile(projectPath, editingNewFile, newFileContent);
      setEditingNewFile(null);
      loadFile(editingNewFile);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [editingNewFile, newFileContent, projectPath, loadFile, provider]);

  const handleCancelNewFile = useCallback(() => {
    setEditingNewFile(null);
    setNewFileContent('');
  }, []);

  const handleEnterMdEdit = useCallback(() => {
    if (!file) return;
    setMdDraft(file.content || '');
    setMdEdit(true);
  }, [file]);

  /** Saves the draft. `overwrite` (the conflict's Overwrite) saves without checking for a change since it was opened. */
  const handleSaveMdEdit = useCallback(async (overwrite = false) => {
    if (!file || mdSaving) return;
    setMdSaving(true);
    try {
      const saved = await provider.writeFile(projectPath, file.path, mdDraft, overwrite ? {} : { baseMtimeMs: file.mtimeMs });
      const mtimeMs = saved && typeof saved.mtimeMs === 'number' ? saved.mtimeMs : undefined;
      const next: FileContent = { ...file, content: mdDraft, size: new Blob([mdDraft]).size, ...(mtimeMs === undefined ? {} : { mtimeMs }) };
      setFile(next);
      // The tab cache too: back on this tab, the saved text and its new mtime, not what was read before.
      cacheFile(file.path, next);
      setSaveConflict(false);
      setMdEdit(false);
    } catch (err: unknown) {
      if (err instanceof FileChangedError) setSaveConflict(true);
      else setError(err instanceof Error ? err.message : String(err));
    } finally {
      setMdSaving(false);
    }
  }, [file, mdDraft, mdSaving, projectPath, provider, cacheFile]);

  const handleCancelMdEdit = useCallback(() => {
    setMdEdit(false);
    setMdDraft('');
    setSaveConflict(false);
  }, []);

  // Report unsaved editor state so DetailPanel's LRU never unmounts this
  // container mid-edit. Neither draft below is persisted anywhere, so eviction
  // would silently discard whatever the user has typed.
  const editorId = persistId ?? projectPath;
  const hasUnsavedEdit =
    (mdEdit && mdDraft !== (file?.content ?? '')) ||
    (editingNewFile !== null && newFileContent !== '');
  useEffect(() => {
    setProjectEditing(originSessionId, editorId, hasUnsavedEdit);
    return () => setProjectEditing(originSessionId, editorId, false);
  }, [originSessionId, editorId, hasUnsavedEdit]);

  // New folder
  const handleNewFolder = useCallback(async (name: string) => {
    setCreatingFolder(false);
    const newPath = currentDirPath === '/' ? '/' + name : currentDirPath + '/' + name;
    try {
      await provider.mkdir(projectPath, newPath);
      // Refresh the file tree instead of loadDir (which would clear the file viewer)
      document.dispatchEvent(new CustomEvent('filetree:refresh'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [currentDirPath, projectPath, provider]);

  // Paste / drop file upload
  const [dragOver, setDragOver] = useState(false);

  // Uploads go through the shared queue (Dec 9 2026): raw bytes, progress, cancel, and an existing
  // file is never replaced without asking (UploadQueue at the bottom of the tree).
  const uploadFiles = useCallback((files: FileList | File[]) => {
    const targetDir = currentDirPath;
    const items = Array.from(files).map((file) => ({ file, relPath: joinRel(targetDir, file.name) }));
    useUploadQueueStore.getState().enqueue(projectPath, items, provider);
  }, [currentDirPath, projectPath, provider]);

  const uploadInputRef = useRef<HTMLInputElement>(null);
  const handleUploadPicked = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (files && files.length > 0) uploadFiles(files);
    e.target.value = '';
  }, [uploadFiles]);

  const handlePaste = useCallback((e: React.ClipboardEvent) => {
    const files = e.clipboardData?.files;
    if (!files || files.length === 0) return;
    e.preventDefault();
    uploadFiles(files);
  }, [uploadFiles]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.dataTransfer.types.includes('Files')) {
      setDragOver(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    if (!e.dataTransfer || e.dataTransfer.files.length === 0) return;
    // Folders are walked (droppedFiles.ts); the entries are taken before the first await.
    void collectDropped(e.dataTransfer, currentDirPath).then((items) => {
      useUploadQueueStore.getState().enqueue(projectPath, items, provider);
    }, (err: unknown) => showToast(`Could not read what was dropped: ${err instanceof Error ? err.message : String(err)}`, 'warning'));
  }, [currentDirPath, projectPath, provider]);

  // Delete file or folder — keyed by full rel path (supports FileTree + context menu)
  interface DeleteTarget { relPath: string; name: string; isDir: boolean; }
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [deleting, setDeleting] = useState(false);
  // Files chosen with ⌘/Ctrl or Shift in the tree (Dec 16 2026): the selection bar acts on them. API only.
  const [chosenPaths, setChosenPaths] = useState<string[]>([]);
  const refreshTree = useCallback(() => document.dispatchEvent(new CustomEvent('filetree:refresh')), []);
  const clearChosen = useCallback(() => {
    setChosenPaths([]);
    fileTreeRef.current?.clearSelection();
  }, []);

  const handleRequestDelete = useCallback(
    (relPath: string, name: string, isDir: boolean) => {
      setDeleteTarget({ relPath, name, isDir });
    },
    [],
  );

  const handleConfirmDelete = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      // This computer's server (Dec 16 2026): into AASC's trash, restorable. A local folder: deleted, as before.
      if (provider.kind === 'api') {
        const [result] = await trashFiles(projectPath, [deleteTarget.relPath]);
        if (!result?.ok) throw new Error(result?.error ?? 'It could not be moved to the trash');
      } else {
        await provider.deleteEntry(projectPath, deleteTarget.relPath);
      }
      setDeleteTarget(null);
      // Refresh the tree and the current directory view so the removed entry disappears.
      document.dispatchEvent(new CustomEvent('filetree:refresh'));
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, projectPath, provider]);

  const handleCancelDelete = useCallback(() => {
    if (deleting) return;
    setDeleteTarget(null);
  }, [deleting]);

  // Context menu
  interface ContextMenuState { x: number; y: number; entry: DirEntry; entryPath: string; }
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const handleContextMenu = useCallback((e: React.MouseEvent, entry: DirEntry) => {
    e.preventDefault();
    e.stopPropagation();
    const entryPath = currentPath === '/' ? '/' + entry.name : currentPath + '/' + entry.name;
    setContextMenu({ x: e.clientX, y: e.clientY, entry, entryPath });
  }, [currentPath]);

  const closeContextMenu = useCallback(() => setContextMenu(null), []);

  const handleContextOpen = useCallback(() => {
    if (!contextMenu) return;
    closeContextMenu();
    handleEntryClick(contextMenu.entry);
  }, [contextMenu, closeContextMenu, handleEntryClick]);

  const handleContextOpenNewTab = useCallback(() => {
    if (!contextMenu) return;
    closeContextMenu();
    const { entry, entryPath } = contextMenu;
    const base = hostedUiPath(`/project-browser?path=${encodeURIComponent(projectPath)}`);
    if (entry.type === 'file') {
      window.open(`${base}&file=${encodeURIComponent(entryPath)}`, '_blank');
    } else {
      window.open(`${base}`, '_blank');
    }
  }, [contextMenu, closeContextMenu, projectPath]);

  const handleContextDelete = useCallback(() => {
    if (!contextMenu) return;
    const { entry, entryPath } = contextMenu;
    closeContextMenu();
    setDeleteTarget({
      relPath: entryPath,
      name: entry.name,
      isDir: entry.type === 'dir',
    });
  }, [contextMenu, closeContextMenu]);

  // Refresh — keep the user's scroll position. saveCurrentScroll persists the
  // current scrollTop to localStorage; loadFile() re-fetches and re-renders;
  // bumping refreshNonce re-fires the restore effect (file.path is unchanged
  // so without this, the restore wouldn't run).
  const handleRefresh = useCallback(() => {
    if (file) {
      saveCurrentScroll();
      loadFile(currentPath);
      setRefreshNonce((n) => n + 1);
    } else {
      loadDir(currentPath);
    }
    // Also refresh the file tree sidebar
    document.dispatchEvent(new CustomEvent('filetree:refresh'));
  }, [currentPath, file, loadDir, loadFile, saveCurrentScroll]);

  // Silent refresh — updates directory listing without clearing file/loading state.
  // Used by the auto-refresh polling interval. Skips when viewing a file (currentPath is a file path).
  const silentRefreshDir = useCallback(async () => {
    // Skip when viewing a file — currentPath is a file path, not a directory
    if (file) return;
    const version = dirVersionRef.current;
    try {
      const data = await provider.listDir(projectPath, currentPath, true);
      // Only apply if no navigation happened while we were fetching
      if (dirVersionRef.current !== version) return;
      setEntries(data.items);
    } catch {
      // Silently ignore — next poll will retry
    }
  }, [projectPath, currentPath, provider, file]);

  // Auto-refresh: poll directory listing every 5 seconds
  useEffect(() => {
    const interval = setInterval(silentRefreshDir, 5000);
    return () => clearInterval(interval);
  }, [silentRefreshDir]);

  // Open the project file browser in a standalone new tab
  const handleOpenProjectView = useCallback(() => {
    // Pass the current browsing directory so the new tab label is meaningful
    const browseDir = file ? currentPath.split('/').slice(0, -1).join('/') || '/' : currentPath;
    if (onOpenBrowserTab) {
      onOpenBrowserTab(projectPath, browseDir);
    } else {
      window.open(hostedUiPath(`/project-browser?path=${encodeURIComponent(projectPath)}`), '_blank');
    }
  }, [projectPath, currentPath, file, onOpenBrowserTab]);

  // Open an arbitrary path on disk (e.g. ~/.config/gcloud/...) in a new browser tab
  const handleOpenExternalPath = useCallback(async () => {
    const input = window.prompt(
      'Open path (absolute, or starting with ~):',
      '~/',
    );
    if (!input || !input.trim()) return;
    try {
      const resolved = await provider.resolvePath(input.trim());
      if (onOpenBrowserTab) {
        onOpenBrowserTab(resolved.root, resolved.rel, resolved.kind === 'file');
      } else {
        window.open(hostedUiPath(`/project-browser?path=${encodeURIComponent(resolved.root)}`), '_blank');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Open failed: ${msg}`, 'error');
    }
  }, [provider, onOpenBrowserTab]);

  const handleRevealInFinder = useCallback(async () => {
    try {
      await provider.reveal(projectPath, file?.path ?? currentPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Reveal failed: ${msg}`, 'error');
    }
  }, [projectPath, currentPath, file, provider]);

  const handleCopyFilePath = useCallback(async () => {
    if (!file) return;
    const rel = file.path.startsWith('/') ? file.path.slice(1) : file.path;
    const base = projectPath.endsWith('/') ? projectPath.slice(0, -1) : projectPath;
    const absPath = rel ? `${base}/${rel}` : base;
    try {
      await navigator.clipboard.writeText(absPath);
      showToast('Path copied', 'success');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(`Copy failed: ${msg}`, 'error');
    }
  }, [projectPath, file]);

  // Save a copy of the open file (Dec 7 2026; lib/fileDownload.ts).
  const handleDownloadFile = useCallback(() => {
    if (!file) return;
    const rel = file.path.replace(/^\/+/, '');
    const saved = downloadFile(
      { streamUrl: provider.streamUrl(projectPath, rel), blobUrl: file.blobUrl, content: file.binary ? undefined : file.content },
      file.name,
    );
    if (!saved) showToast('This file can’t be downloaded from here.', 'error');
  }, [provider, projectPath, file]);

  // A folder from the tree as a .zip (Dec 9 2026; GET /api/files/archive).
  const handleDownloadFolder = useCallback((relPath: string) => {
    downloadFolder(projectPath, relPath);
  }, [projectPath]);

  // Format the currently viewed file (JSON / XML / SVG)
  const handleFormatFile = useCallback(() => {
    if (!file || file.binary || !file.content) return;
    const ext = (file.ext ?? file.path.split('.').pop() ?? '').toLowerCase();
    let formatted: string | null = null;
    if (ext === 'json') {
      try { formatted = JSON.stringify(JSON.parse(file.content), null, 2); } catch { /* invalid JSON */ }
    } else if (ext === 'xml' || ext === 'svg' || ext === 'html' || ext === 'xhtml') {
      formatted = formatXml(file.content);
    }
    if (formatted !== null && formatted !== file.content) {
      setFile({ ...file, content: formatted });
    }
  }, [file]);

  // Find-in-file callbacks
  const handleFindTermChange = useCallback((term: string, caseSensitive: boolean) => {
    setFindTerm(term);
    setFindCaseSensitive(caseSensitive);
  }, []);

  const [findScrollTarget, setFindScrollTarget] = useState<{ line: number; key: number } | null>(null);
  const [findActiveMatch, setFindActiveMatch] = useState<{ line: number; col: number } | null>(null);
  // Flat active match index (and total) — used by rendered views (markdown, TeX)
  // that walk the DOM rather than scrolling by line number.
  const [findActiveIdx, setFindActiveIdx] = useState<number>(-1);

  const handleFindActiveMatchChange = useCallback(
    (match: { line: number; col: number } | null) => {
      setFindActiveMatch(match);
    },
    [],
  );

  const handleFindActiveIdxChange = useCallback((idx: number) => {
    setFindActiveIdx(idx);
  }, []);

  const handleFindScrollToLine = useCallback((lineNumber: number) => {
    // Virtualized view: element may not be in DOM — pass scroll target via state/props
    setFindScrollTarget({ line: lineNumber, key: Date.now() });
    // Non-virtualized view: element is always in DOM — scroll after next paint
    requestAnimationFrame(() => {
      const el = document.getElementById(`fv-line-${lineNumber}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    });
  }, []);

  const handleCloseFindInFile = useCallback(() => {
    setShowFindInFile(false);
    setFindTerm('');
    setFindCaseSensitive(false);
    setFindActiveMatch(null);
    setFindActiveIdx(-1);
  }, []);

  // ---------------------------------------------------------------------------
  // DOM-side find highlighting for rendered views (markdown).
  // The line-anchor approach (`fv-line-N`) only works for raw code views; the
  // rendered markdown DOM has no line markers. We walk text nodes, wrap matches
  // with <mark> spans, and scroll the active one into view.
  // ---------------------------------------------------------------------------
  const findMarksRef = useRef<HTMLElement[]>([]);

  // Re-wrap matches whenever the term, case mode, or rendered content changes.
  useEffect(() => {
    const root = markdownRef.current;
    if (!root) return;
    const isRenderedMd = file?.ext === 'md' || file?.ext === 'mdx';
    if (!isRenderedMd) return;

    // Always unwrap previous marks before (re)wrapping.
    const unwrap = () => {
      for (const mark of findMarksRef.current) {
        const parent = mark.parentNode;
        if (!parent) continue;
        while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
        parent.removeChild(mark);
      }
      findMarksRef.current = [];
      root.normalize();
    };
    unwrap();

    if (!findTerm) return;
    const needle = normalizeForSearch(findTerm, findCaseSensitive);
    if (!needle) return;

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
        // Skip text inside our own previous marks (defensive — unwrap should
        // already have removed them).
        const parent = node.parentElement;
        if (parent?.classList.contains('find-match')) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const textNodes: Text[] = [];
    let cur: Node | null = walker.nextNode();
    while (cur) {
      textNodes.push(cur as Text);
      cur = walker.nextNode();
    }

    const newMarks: HTMLElement[] = [];
    for (const text of textNodes) {
      const value = text.nodeValue ?? '';
      const haystack = normalizeForSearch(value, findCaseSensitive);
      let idx = haystack.indexOf(needle);
      if (idx === -1) continue;
      const fragment = document.createDocumentFragment();
      let last = 0;
      while (idx !== -1) {
        if (idx > last) fragment.appendChild(document.createTextNode(value.slice(last, idx)));
        const mark = document.createElement('mark');
        mark.className = 'find-match';
        mark.textContent = value.slice(idx, idx + findTerm.length);
        fragment.appendChild(mark);
        newMarks.push(mark);
        last = idx + findTerm.length;
        idx = haystack.indexOf(needle, last);
      }
      if (last < value.length) fragment.appendChild(document.createTextNode(value.slice(last)));
      text.parentNode?.replaceChild(fragment, text);
    }
    findMarksRef.current = newMarks;

    return unwrap;
    // We intentionally re-run when the rendered file content changes too.
  }, [findTerm, findCaseSensitive, file?.ext, file?.content]);

  // Update the active match class + scroll when the active index changes.
  useEffect(() => {
    const marks = findMarksRef.current;
    if (marks.length === 0) return;
    for (const m of marks) {
      m.classList.remove('find-match-active');
      m.classList.add('find-match');
    }
    if (findActiveIdx < 0 || findActiveIdx >= marks.length) return;
    const active = marks[findActiveIdx];
    active.classList.remove('find-match');
    active.classList.add('find-match-active');
    active.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [findActiveIdx, findTerm, findCaseSensitive, file?.content]);

  // Listen for content search event (Cmd/Ctrl+F from keyboard shortcut handler)
  useEffect(() => {
    function handleContentSearch() {
      if (rootRef.current?.offsetParent === null) return;
      setShowContentSearch(true);
    }
    document.addEventListener('projectTab:contentSearch', handleContentSearch);
    return () => document.removeEventListener('projectTab:contentSearch', handleContentSearch);
  }, []);

  // Listen for find-in-file event (Cmd/Ctrl+F from keyboard shortcut handler)
  useEffect(() => {
    function handleFindInFile() {
      if (rootRef.current?.offsetParent === null) return;
      setShowFindInFile(true);
    }
    document.addEventListener('projectTab:findInFile', handleFindInFile);
    return () => document.removeEventListener('projectTab:findInFile', handleFindInFile);
  }, []);

  // File browser keyboard shortcuts — triggered by the global shortcut system
  useEffect(() => {
    function handleFileBrowserAction(e: Event) {
      // Only act when this ProjectTab instance is visible (not hidden via display:none)
      if (rootRef.current?.offsetParent === null) return;
      const { actionId } = (e as CustomEvent<{ actionId: string }>).detail;
      switch (actionId) {
        case 'fileBrowserSearch':         setShowSearch(true); break;
        case 'fileBrowserContentSearch':  setShowContentSearch(true); break;
        case 'fileBrowserNewFile':        setCreatingFile(true); break;
        case 'fileBrowserNewFolder':      setCreatingFolder(true); break;
        case 'fileBrowserRefresh':        handleRefresh(); break;
        case 'fileBrowserOpenNewTab':     handleOpenProjectView(); break;
        case 'fileBrowserFormat':         handleFormatFile(); break;
        case 'fileBrowserToggleOutline':  setShowOutline(p => !p); break;
        case 'fileBrowserToggleWordWrap': setWordWrap(p => !p); break;
        case 'fileBrowserFullscreen':     setShowFullscreen(true); break;
      }
    }
    document.addEventListener('fileBrowser:action', handleFileBrowserAction);
    return () => document.removeEventListener('fileBrowser:action', handleFileBrowserAction);
  }, [handleRefresh, handleOpenProjectView, handleFormatFile]);

  // Split drag handlers
  const handleSplitMouseDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    splitDragging.current = true;
    const startX = e.clientX;
    const startRatio = splitRatio;
    const container = splitContainerRef.current;
    if (!container) return;
    const containerWidth = container.offsetWidth;

    const onMouseMove = (ev: MouseEvent) => {
      if (!splitDragging.current) return;
      const delta = ev.clientX - startX;
      const newRatio = Math.max(0.2, Math.min(0.8, startRatio + delta / containerWidth));
      setSplitRatio(newRatio);
    };
    const onMouseUp = () => {
      splitDragging.current = false;
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
  }, [splitRatio]);

  // Tree panel divider drag handler
  const onTreeDividerDown = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = treePanelWidthRef.current;
    const onMove = (ev: MouseEvent) => {
      const newWidth = Math.max(140, Math.min(600, startWidth + (ev.clientX - startX)));
      setTreePanelWidth(newWidth);
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      try { localStorage.setItem('file-browser:tree-panel-width', String(treePanelWidthRef.current)); } catch { /* ignore */ }
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, []);

  // Breadcrumb segments
  const breadcrumbs = currentPath.split('/').filter(Boolean);
  const projectName = projectPath.split('/').filter(Boolean).pop() || projectPath;

  // The collapse toggle lives in the breadcrumb row, which only exists when a
  // file is open — so a collapsed pane only makes sense with a file open.
  const collapsed = paneCollapsed && !!file;

  // Reusable breadcrumb element (shown in both the normal toolbar and the
  // collapsed strip) so the two stay in sync.
  const breadcrumbNode = (
    <div className={styles.breadcrumb}>
      {breadcrumbs.map((seg, i) => {
        const isLast = i === breadcrumbs.length - 1;
        const segPath = '/' + breadcrumbs.slice(0, i + 1).join('/');
        return (
          <span key={segPath}>
            {i > 0 && <span className={styles.breadSep}>/</span>}
            {isLast ? (
              <span className={styles.breadCurrent}>{seg}</span>
            ) : (
              <span className={styles.breadSep} style={{ color: 'var(--text-secondary)' }}>{seg}</span>
            )}
          </span>
        );
      })}
    </div>
  );

  // Chevron toggle button — collapses the pane to a strip, or expands it again.
  // Down chevron = open (click to collapse); right chevron = collapsed (click to expand).
  const collapseToggleBtn = (
    <button
      className={styles.iconBtn}
      onClick={() => setPaneCollapsed((c) => !c)}
      title={collapsed ? 'Expand file viewer' : 'Collapse file viewer'}
      aria-label={collapsed ? 'Expand file viewer' : 'Collapse file viewer'}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
        {collapsed ? <path d="M6 2l6 6-6 6V2z" /> : <path d="M2 6l6 6 6-6H2z" />}
      </svg>
    </button>
  );

  // Determine if we're showing file content (from tab or direct) or directory listing
  const showingFile = file && activeTabPath;
  const showingEditor = editingNewFile !== null;

  // Directory path for context (file's parent dir or current dir)
  const dirPath = useMemo(() => {
    if (showingFile || showingEditor) {
      const path = showingFile ? currentPath : editingNewFile!;
      const parts = path.split('/').filter(Boolean);
      parts.pop();
      return '/' + parts.join('/');
    }
    return currentPath;
  }, [showingFile, showingEditor, currentPath, editingNewFile]);

  const navigate = useNavigate();
  const isPhone = useIsMobile();

  // Favorited saved selections for the open markdown file — highlighted inline
  // (click a highlight → open the saved record in the REVIEW tab; Lite's AI POPUPS).
  const [savedSelTerms, setSavedSelTerms] = useState<SavedSelectionTerm[]>([]);
  // Key on the extension, not the whole `file` object — the highlight set only
  // depends on which file is open, so editing its content must not re-query.
  const activeFileExt = file?.ext;
  useEffect(() => {
    const isMd = activeFileExt === 'md' || activeFileExt === 'mdx';
    if (!activeTabPath || !isMd) { setSavedSelTerms([]); return; }
    let cancelled = false;
    listFavoritedByFile(activeTabPath)
      .then((rows) => {
        if (!cancelled) setSavedSelTerms(rows.map((r) => ({ text: r.selection, uuid: r.uuid, alias: r.alias })));
      })
      .catch(() => { if (!cancelled) setSavedSelTerms([]); });
    return () => { cancelled = true; };
  }, [activeTabPath, activeFileExt]);

  // Lite has no REVIEW, so a highlight opens in this session's AI POPUPS tab. A phone or a window with no
  // session has no such tab to switch to: there it stays plain text. The highlights are only read when a file
  // opens, so one can outlive its record: say so rather than switch to a tab that doesn't show it.
  const openSavedSelection = useMemo(() => {
    if (!IS_LITE) return (uuid: string) => navigate(`/review?uuid=${encodeURIComponent(uuid)}`);
    if (isPhone || !originSessionId) return null;
    return async (uuid: string) => {
      try {
        if (!(await findByUuid(uuid))) {
          showToast('This saved lookup was deleted', 'info');
          return;
        }
      } catch {
        showToast('Could not read this saved lookup', 'error');
        return;
      }
      setShowFullscreen(false);
      useUiStore.getState().setFocusedAiPopup({ sessionId: originSessionId, uuid });
      document.dispatchEvent(new CustomEvent('detailTabs:switchTab', { detail: { tabId: 'aiPopups' } }));
    };
  }, [navigate, isPhone, originSessionId]);

  const mdRehypePlugins = useMemo(
    () => [rehypeHighlight, makeSavedSelectionsPlugin(savedSelTerms)],
    [savedSelTerms],
  );

  // Shared ReactMarkdown components — used by inline + fullscreen viewers.
  const mdComponents = useMemo(() => ({
    // A link to a project file opens it in its own file tab, whatever its type (Nov 24 2026: was
    // .md only, so a video or PDF link opened a blank browser window); a folder link reveals it in
    // the tree. Web, mail and #heading links stay with the browser. See lib/markdownLinkTarget.ts.
    a: ({ children, href, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => {
      const target = resolveMarkdownLink(href, currentPath);
      if (target.kind === 'external') {
        // A web link shows in the session's BROWSER tab (Dec 15 2026); ⌘-click or no tab keeps the new window.
        return <a {...props} href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => handleWebLinkClick(e, href)}>{children}</a>;
      }
      const open = (e: React.MouseEvent) => {
        e.preventDefault();
        if (target.kind === 'file') {
          void loadFile(target.path);
        } else if (target.kind === 'folder') {
          setTreePanelCollapsed(false);
          setMobileTreeOpen(true);
          // A collapsed tree mounts on this commit, so its handle exists only on the next frame.
          requestAnimationFrame(() => fileTreeRef.current?.revealDir(target.path));
        } else {
          showToast('This link points outside the project', 'error');
        }
      };
      return <a {...props} href={href} onClick={open}>{children}</a>;
    },
    img: ({ src, alt, ...props }: React.ImgHTMLAttributes<HTMLImageElement>) => {
      if (!src || typeof src !== 'string') return <img {...props} src={src} alt={alt} />;
      if (/^(?:[a-z]+:)?\/\//i.test(src) || src.startsWith('data:') || src.startsWith('blob:') || src.startsWith('/api/')) {
        return <img {...props} src={src} alt={alt} />;
      }
      const dir = (currentPath || '').includes('/') ? (currentPath || '').slice(0, (currentPath || '').lastIndexOf('/')) : '';
      const joined = src.startsWith('/') ? src.slice(1) : (dir ? `${dir}/${src}` : src);
      const parts = joined.split('/');
      const resolved: string[] = [];
      for (const part of parts) {
        if (part === '..') resolved.pop();
        else if (part !== '.' && part !== '') resolved.push(part);
      }
      const resolvedPath = '/' + resolved.join('/');
      return <img {...props} src={provider.streamUrl(projectPath, resolvedPath)} alt={alt} />;
    },
    h1: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => <h1 id={headingSlug(childrenToText(children))} {...props}>{children}</h1>,
    h2: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => <h2 id={headingSlug(childrenToText(children))} {...props}>{children}</h2>,
    h3: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => <h3 id={headingSlug(childrenToText(children))} {...props}>{children}</h3>,
    h4: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => <h4 id={headingSlug(childrenToText(children))} {...props}>{children}</h4>,
    h5: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => <h5 id={headingSlug(childrenToText(children))} {...props}>{children}</h5>,
    h6: ({ children, ...props }: React.HTMLAttributes<HTMLHeadingElement>) => <h6 id={headingSlug(childrenToText(children))} {...props}>{children}</h6>,
    // Saved-selection highlight marks injected by makeSavedSelectionsPlugin carry
    // a data-saved-uuid; clicking opens the record in REVIEW. Other <mark>s pass through.
    mark: ({ children, ...props }: React.HTMLAttributes<HTMLElement>) => {
      const uuid = (props as Record<string, unknown>)['data-saved-uuid'] as string | undefined;
      if (!uuid) return <mark {...props}>{children}</mark>;
      const open = openSavedSelection;
      if (!open) return <mark className="saved-selection-plain">{children}</mark>;
      return (
        <mark
          className="saved-selection"
          title={props.title}
          role="button"
          tabIndex={0}
          onClick={() => void open(uuid)}
        >
          {children}
        </mark>
      );
    },
  }), [currentPath, loadFile, provider, projectPath, openSavedSelection]);

  // ---- Mobile toolbar overflow ---------------------------------------------
  // The icon bar carries 16 actions at 28px each (~500px) and had NO overflow
  // handling, so on a 390px phone the tail was simply unreachable. Below the
  // breakpoint the tail collapses into a "⋯" portaled grid instead.
  const iconOverflow = useMediaQuery('(max-width: 480px)');
  const [overflowOpen, setOverflowOpen] = useState(false);
  const overflowBtnRef = useRef<HTMLButtonElement>(null);
  const overflowMenuRef = useRef<HTMLDivElement>(null);
  const [overflowPos, setOverflowPos] = useState<{ top: number; left: number } | null>(null);

  // Never leave the menu mounted after the breakpoint goes away (rotate to
  // landscape / resize): its buttons would also be rendering inline.
  useEffect(() => {
    if (!iconOverflow) setOverflowOpen(false);
  }, [iconOverflow]);

  // Place from the trigger's viewport rect and clamp inside the window.
  // `capture: true` on scroll is required — scroll does not bubble, so an
  // inner container's scroll is only observable during the capture phase
  // (same gotcha documented for QueueMovePicker's placement).
  useLayoutEffect(() => {
    if (!overflowOpen) return;
    const place = () => {
      const btn = overflowBtnRef.current;
      const menu = overflowMenuRef.current;
      if (!btn) return;
      const a = btn.getBoundingClientRect();
      const mw = menu?.offsetWidth ?? 220;
      const mh = menu?.offsetHeight ?? 200;
      const PAD = 8;
      const left = Math.max(PAD, Math.min(a.right - mw, window.innerWidth - mw - PAD));
      // Flip above the trigger when there isn't room below.
      const below = a.bottom + 6;
      const top = below + mh + PAD > window.innerHeight
        ? Math.max(PAD, a.top - mh - 6)
        : below;
      setOverflowPos((prev) => (prev && prev.top === top && prev.left === left ? prev : { top, left }));
    };
    place();
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [overflowOpen]);

  // Close on outside click / Escape. The trigger is excluded so its own
  // onClick owns the toggle rather than being re-opened by this handler.
  useEffect(() => {
    if (!overflowOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (overflowMenuRef.current?.contains(t) || overflowBtnRef.current?.contains(t)) return;
      setOverflowOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOverflowOpen(false); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [overflowOpen]);

  // Toolbar actions that move into the mobile overflow menu. Extracted as a
  // variable (not duplicated JSX) so the SAME elements render either inline
  // in .iconBar on desktop or inside the portaled grid on mobile — rendering
  // both would double every handler.
  const overflowIcons = (
    <>
          <Tooltip {...tooltips.projFindInFile}>
            <button
              className={`${styles.iconBtn} ${showFindInFile ? styles.iconBtnActive : ''}`}
              onClick={() => setShowFindInFile((p) => !p)}
              disabled={!file || !!file.binary}
              aria-label={tooltips.projFindInFile.label}
            >
              <IconFindInFile />
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projNewFile}>
            <button
              className={styles.iconBtn}
              onClick={() => { setTreePanelCollapsed(false); setCreatingFile(true); }}
              aria-label={tooltips.projNewFile.label}
            >
              <IconNewFile />
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projNewFolder}>
            <button
              className={styles.iconBtn}
              onClick={() => { setTreePanelCollapsed(false); setCreatingFolder(true); }}
              aria-label={tooltips.projNewFolder.label}
            >
              <IconNewFolder />
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projUpload}>
            <button
              className={styles.iconBtn}
              onClick={() => { setTreePanelCollapsed(false); uploadInputRef.current?.click(); }}
              aria-label={tooltips.projUpload.label}
            >
              <IconUpload />
            </button>
          </Tooltip>
          {provider.kind === 'api' && (
            <Tooltip {...tooltips.projTrash}>
              <button
                className={styles.iconBtn}
                onClick={() => useUiStore.getState().openModal(TRASH_MODAL_ID)}
                aria-label={tooltips.projTrash.label}
              >
                <IconTrashBin />
              </button>
            </Tooltip>
          )}
          <Tooltip {...tooltips.projOpenInTab}>
            <button className={styles.iconBtn} onClick={handleOpenProjectView} aria-label={tooltips.projOpenInTab.label}>
              <IconOpenProjectView />
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projOpenExternal}>
            <button
              className={styles.iconBtn}
              onClick={() => { void handleOpenExternalPath(); }}
              aria-label={tooltips.projOpenExternal.label}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M2 4h5l1.5 1.5H14V13H2V4z" />
                <path d="M9 9h4M11 7l2 2-2 2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projRevealInFinder}>
            <button className={styles.iconBtn} onClick={handleRevealInFinder} aria-label={tooltips.projRevealInFinder.label}>
              <IconRevealInFinder />
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projFormat}>
            <button
              className={styles.iconBtn}
              onClick={handleFormatFile}
              disabled={!file || !!file.binary}
              aria-label={tooltips.projFormat.label}
            >
              <IconFormat />
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projOutline}>
            <button
              className={`${styles.iconBtn} ${showOutline ? styles.iconBtnActive : ''}`}
              onClick={() => setShowOutline((p) => !p)}
              disabled={!file || (file.ext !== 'md' && file.ext !== 'mdx')}
              aria-label={tooltips.projOutline.label}
            >
              <IconOutline />
            </button>
          </Tooltip>
          <Tooltip {...(mdEdit ? tooltips.projMdEditExit : tooltips.projMdEditEnter)}>
            <button
              className={`${styles.iconBtn} ${mdEdit ? styles.iconBtnActive : ''}`}
              onClick={() => (mdEdit ? handleCancelMdEdit() : handleEnterMdEdit())}
              // Any text file (Dec 16 2026; Markdown only before): not binary, media, a sheet or a document.
              disabled={!file || typeof file.content !== 'string' || !!file.binary || !!file.streamable}
              aria-label={(mdEdit ? tooltips.projMdEditExit : tooltips.projMdEditEnter).label}
            >
              <IconEdit />
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projWordWrap}>
            <button
              className={`${styles.iconBtn} ${wordWrap ? styles.iconBtnActive : ''}`}
              onClick={() => setWordWrap((p) => !p)}
              disabled={!file || !!file.binary}
              aria-label={tooltips.projWordWrap.label}
            >
              <IconWordWrap />
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projFullscreen}>
            <button
              className={styles.iconBtn}
              onClick={() => setShowFullscreen(true)}
              disabled={!file}
              aria-label={tooltips.projFullscreen.label}
            >
              <IconFullscreen />
            </button>
          </Tooltip>
          <span className={styles.iconBarSep} />
          <Tooltip {...tooltips.projCollapseAll}>
            <button
              className={styles.iconBtn}
              onClick={() => fileTreeRef.current?.collapseAll()}
              disabled={treePanelCollapsed}
              aria-label={tooltips.projCollapseAll.label}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M2 4l1.5-1.5h3L8 4h6v8H2V4z" />
                <path d="M5 9l3-3 3 3" />
                <path d="M5 12l3-3 3 3" />
              </svg>
            </button>
          </Tooltip>
          <Tooltip {...tooltips.projRefresh}>
            <button
              className={styles.iconBtn}
              onClick={handleRefresh}
              aria-label={tooltips.projRefresh.label}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M13 3v4h-4" />
                <path d="M13 7a5 5 0 1 0-1.5 3.5" />
              </svg>
            </button>
          </Tooltip>
    </>
  );

  return (
    <div ref={rootRef} className={styles.projectTab}>
      {popup.active && originSessionId && (
        <SelectionPopup
          selection={popup.active}
          originSessionId={originSessionId}
          onClose={popup.close}
          currentFilePath={activeTabPath || undefined}
        />
      )}
      {popupFs.active && originSessionId && (
        <SelectionPopup
          selection={popupFs.active}
          originSessionId={originSessionId}
          onClose={popupFs.close}
          currentFilePath={activeTabPath || undefined}
        />
      )}
      {/* Collapsed strip — the whole pane folds to this single breadcrumb row.
          The expand chevron lives here so it survives the collapse. */}
      {collapsed && (
        <div className={`${styles.toolbar} ${styles.collapsedStrip}`}>
          {collapseToggleBtn}
          {breadcrumbNode}
          <Tooltip {...tooltips.projCopyPath}>
            <button
              className={styles.iconBtn}
              onClick={handleCopyFilePath}
              aria-label={tooltips.projCopyPath.label}
            >
              <IconCopy />
            </button>
          </Tooltip>
          {file && (
            <Tooltip {...tooltips.projDownload}>
              <button
                className={styles.iconBtn}
                onClick={handleDownloadFile}
                aria-label={tooltips.projDownload.label}
              >
                <IconDownload />
              </button>
            </Tooltip>
          )}
        </div>
      )}

      {/* Icon toolbar */}
      {!collapsed && (
      <div className={styles.iconBar}>
        {/* Mobile-only file-tree toggle. Hidden above 480px (CSS), where the
            tree is a permanently-visible side panel and this would be a
            duplicate of the sidebar's own collapse chevron. First in the bar
            because on a phone it is the entry point to everything else here —
            without a file open, most of the other buttons are disabled. */}
        <button
          className={`${styles.iconBtn} ${styles.mobileTreeToggle} ${mobileTreeOpen ? styles.iconBtnActive : ''}`}
          onClick={() => setMobileTreeOpen((o) => !o)}
          aria-label={mobileTreeOpen ? 'Close file browser' : 'Browse files'}
          aria-expanded={mobileTreeOpen}
          title={mobileTreeOpen ? 'Close file browser' : 'Browse files'}
        >
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M2 4l1.5-1.5h3L8 4h6v8H2V4z" />
          </svg>
        </button>
        <Tooltip {...tooltips.projSearchFiles}>
          <button className={styles.iconBtn} onClick={() => setShowSearch(true)} aria-label={tooltips.projSearchFiles.label}>
            <IconSearch />
          </button>
        </Tooltip>
        <Tooltip {...tooltips.projSearchContent}>
          <button className={styles.iconBtn} onClick={() => setShowContentSearch(true)} aria-label={tooltips.projSearchContent.label}>
            <IconContentSearch />
          </button>
        </Tooltip>
        {!iconOverflow && overflowIcons}
        {iconOverflow && (
          <button
            ref={overflowBtnRef}
            className={`${styles.iconBtn} ${overflowOpen ? styles.iconBtnActive : ''}`}
            onClick={() => setOverflowOpen((o) => !o)}
            aria-label="More actions"
            aria-expanded={overflowOpen}
            aria-haspopup="menu"
            title="More actions"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor">
              <circle cx="3" cy="8" r="1.4" />
              <circle cx="8" cy="8" r="1.4" />
              <circle cx="13" cy="8" r="1.4" />
            </svg>
          </button>
        )}
      </div>
      )}

      {/* Portaled to <body>: .iconBar sits inside scrolling/overflow-hidden
          ancestors that would clip an in-tree absolute menu, and portaling
          re-parents it into the root stacking context — hence the 10000+
          z-index band shared with the app's other body-portaled overlays
          rather than a small value it would "deserve" as a toolbar child. */}
      {iconOverflow && overflowOpen && createPortal(
        <div
          ref={overflowMenuRef}
          className={styles.iconOverflowMenu}
          style={overflowPos ? { top: overflowPos.top, left: overflowPos.left } : { visibility: 'hidden' }}
          role="menu"
          aria-label="More actions"
          // Any action closes the menu — every button here is a terminal
          // action, so leaving it covering the content afterwards would
          // repeat the file-tree overlay's original mistake.
          onClick={() => setOverflowOpen(false)}
        >
          {overflowIcons}
        </div>,
        document.body,
      )}

      {/* (tabs + breadcrumb are inside the viewer panel below) */}

      {/* VS Code-style split: tree left + viewer right */}
      {!collapsed && (
      <div className={styles.vscodeSplit}>
        {/* Left: File tree panel (supports paste & drag-drop file upload) */}
        <div
          ref={treePanelRef}
          className={`${styles.treePanel} ${treePanelCollapsed ? styles.treePanelCollapsed : ''} ${dragOver ? styles.treePanelDragOver : ''} ${mobileTreeOpen ? styles.treePanelMobileOpen : ''}`}
          // The inline width is the DESKTOP resizable width. At <=480px the
          // stylesheet overrides it with `width: 100% !important` — an inline
          // style would otherwise win over the media query and leave the
          // overlay stuck at 220px. See ProjectTab.module.css's mobile block.
          style={treePanelCollapsed ? undefined : { width: treePanelWidth, minWidth: treePanelWidth }}
          tabIndex={0}
          onPaste={handlePaste}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div className={styles.treePanelHeader}>
            {!treePanelCollapsed && <span className={styles.treePanelTitle}>{projectName}</span>}
            <button
              className={styles.treePanelToggle}
              onClick={() => setTreePanelCollapsed((c) => !c)}
              title={treePanelCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor">
                {treePanelCollapsed ? (
                  <path d="M6 2l6 6-6 6V2z" />
                ) : (
                  <path d="M10 14l-6-6 6-6v12z" />
                )}
              </svg>
            </button>
          </div>
          {/* Inline new file/folder inputs */}
          {!treePanelCollapsed && creatingFile && (
            <InlineInput
              placeholder="filename.ext"
              onSubmit={handleNewFile}
              onCancel={() => setCreatingFile(false)}
            />
          )}
          {!treePanelCollapsed && creatingFolder && (
            <InlineInput
              placeholder="folder name"
              onSubmit={handleNewFolder}
              onCancel={() => setCreatingFolder(false)}
            />
          )}
          {!treePanelCollapsed && (
          <div className={styles.treePanelBody}>
            {provider.kind === 'api' && (
              <FileSelectionBar root={projectPath} paths={chosenPaths} onClear={clearChosen} onChanged={refreshTree} />
            )}
            <FileTree
              ref={fileTreeRef}
              projectPath={projectPath}

              onFileSelect={(relPath) => {
                loadFile(relPath);
                // Auto-close the mobile overlay — without this you pick a file
                // and the tree stays covering the very content you opened.
                // No-op on desktop, where mobileTreeOpen is never set.
                setMobileTreeOpen(false);
              }}
              onDirSelect={(relPath) => {
                setCurrentPath(relPath);
                setCurrentPathIsFile(false);
                onPathChange?.(relPath, false);
                // Expanding a directory is NOT a terminal action — the user is
                // still navigating, so the overlay deliberately stays open.
              }}
              activeFilePath={activeTabPath}
              onRequestDelete={handleRequestDelete}
              onRequestDownload={provider.kind === 'api' ? handleDownloadFolder : undefined}
              onSelectionChange={provider.kind === 'api' ? setChosenPaths : undefined}
            />
            <UploadQueue />
            <input ref={uploadInputRef} type="file" multiple hidden onChange={handleUploadPicked} data-testid="project-upload-input" />
          </div>
          )}
        </div>

        {/* Resizable divider */}
        {!treePanelCollapsed && <div className={styles.treeDivider} onMouseDown={onTreeDividerDown} />}

        {/* Right: Viewer panel with tabs */}
        <div className={styles.viewerPanel}>
          {/* File tabs bar */}
          {tabs.length > 0 && (
            <div className={styles.tabBar}>
              {tabs.map((tab) => (
                <div
                  key={tab.path}
                  className={`${styles.fileTab} ${activeTabPath === tab.path ? styles.fileTabActive : ''}`}
                  onClick={() => handleTabClick(tab)}
                  title={tab.path}
                >
                  <FileTypeIcon name={tab.name} isDir={false} className={styles.fileTabIcon} />
                  <span className={styles.fileTabName}>{tab.name}</span>
                  <Tooltip {...tooltips.projCloseTab}>
                    <button
                      className={styles.fileTabClose}
                      onClick={(e) => handleTabClose(tab.path, e)}
                      aria-label={tooltips.projCloseTab.label}
                    >
                      &times;
                    </button>
                  </Tooltip>
                </div>
              ))}
            </div>
          )}

          {/* File path indicator (read-only breadcrumb, no navigation — use tree on left) */}
          {file && (
            <div className={styles.toolbar}>
              {collapseToggleBtn}
              {breadcrumbNode}
              <Tooltip {...tooltips.projCopyPath}>
                <button
                  className={styles.iconBtn}
                  onClick={handleCopyFilePath}
                  aria-label={tooltips.projCopyPath.label}
                >
                  <IconCopy />
                </button>
              </Tooltip>
              <Tooltip {...tooltips.projDownload}>
                <button
                  className={styles.iconBtn}
                  onClick={handleDownloadFile}
                  aria-label={tooltips.projDownload.label}
                >
                  <IconDownload />
                </button>
              </Tooltip>
            </div>
          )}

          {/* Viewer content area */}
          <div className={styles.contentCol}>
          {showFindInFile && file && !file.binary && (
            <FindInFileBar
              fileContent={file.content || ''}
              onClose={handleCloseFindInFile}
              onScrollToLine={handleFindScrollToLine}
              onTermChange={handleFindTermChange}
              onActiveMatchChange={handleFindActiveMatchChange}
              onActiveIdxChange={handleFindActiveIdxChange}
            />
          )}
          <div className={styles.content} ref={splitContainerRef}>
            {loading && <div className={styles.empty}>Loading...</div>}

            {error && <div className={styles.empty} style={{ color: 'var(--accent-red)' }}>{error}</div>}

            {/* New file editor */}
            {!loading && !error && showingEditor && (
              <div className={styles.newFileEditor}>
                <div className={styles.newFileHeader}>
                  <span className={styles.newFileName}>{editingNewFile}</span>
                  <div className={styles.newFileActions}>
                    <button className={styles.newFileSave} onClick={handleSaveNewFile}>Save</button>
                    <button className={styles.newFileCancel} onClick={handleCancelNewFile}>Cancel</button>
                  </div>
                </div>
                <textarea
                  className={styles.newFileTextarea}
                  value={newFileContent}
                  onChange={e => setNewFileContent(e.target.value)}
                  placeholder="Type file content..."
                  autoFocus
                  spellCheck={false}
                />
              </div>
            )}

            {/* Welcome message (no file open, no tabs) */}
            {!loading && !error && !file && !showingEditor && (
              <div className={styles.viewerWelcome}>
                <span>{'\u{1F4C2}'}</span>
                {/* Two phrasings, because the affordance genuinely differs by
                    width: above 480px the tree is a visible side panel; at or
                    below it, the tree is an overlay reached from the toolbar
                    button. The old single string named the sidebar
                    unconditionally, so on a phone it pointed at UI that was
                    `display: none` — instructions to use something absent. */}
                <span className={styles.welcomeHintDesktop}>Select a file from the tree to view</span>
                <span className={styles.welcomeHintMobile}>Tap the folder icon above to browse files</span>
              </div>
            )}

            {/* File viewer */}
            {!loading && !error && file && !showingEditor && !showFullscreen && (
              <div className={styles.fileViewer}>
                {file.sheets && file.sheets.length > 0 ? (
                  <ExcelViewer key={file.path} sheets={file.sheets} positionKey={fileScrollKey} />
                ) : isWordExt(file.ext) ? (
                  <WordViewer key={file.path} html={file.docHtml} error={file.docError} positionKey={fileScrollKey} />
                ) : file.streamable && file.ext === 'pdf' && file.blobUrl ? (
                  <Suspense fallback={<div className={styles.empty}>Loading PDF…</div>}><PdfViewer key={file.path} src={file.blobUrl} name={file.name} positionKey={pdfReadingKey(projectPath, file.path)} /></Suspense>
                ) : file.streamable && file.blobUrl && isImageExt(file.ext) ? (
                  <ImageViewer
                    key={file.path}
                    src={file.blobUrl}
                    alt={file.name}
                    filePath={file.path}
                    caption={`${file.name} — ${formatSize(file.size)}`}
                  />
                ) : file.streamable && file.blobUrl && (isVideoExt(file.ext) || isAudioExt(file.ext)) ? (
                  <MediaViewer key={file.path} file={file} positionKey={fileScrollKey} />
                ) : file.binary ? (
                  <div className={styles.empty}>
                    Binary file ({formatSize(file.size)})
                  </div>
                ) : file.ext === 'tex' && !mdEdit ? (
                  <TexViewer key={file.path} source={file.content || ''} fileKey={file.path} positionKey={fileScrollKey} />
                ) : mdEdit && typeof file.content === 'string' ? (
                  <div className={styles.newFileEditor}>
                    <div className={styles.newFileHeader}>
                      <span className={styles.newFileName}>{file.path}</span>
                      <div className={styles.newFileActions}>
                        {saveConflict ? (
                          <>
                            <span className={styles.saveConflict} role="alert">Changed on this computer since you opened it.</span>
                            <button className={styles.newFileSave} onClick={() => { void handleSaveMdEdit(true); }} disabled={mdSaving}>
                              Overwrite
                            </button>
                            <button
                              className={styles.newFileCancel}
                              onClick={() => { handleCancelMdEdit(); void loadFile(file.path); }}
                              disabled={mdSaving}
                              title="Drop your edits and open the file as it is now"
                            >
                              Reload
                            </button>
                          </>
                        ) : (
                        <button
                          className={styles.newFileSave}
                          onClick={() => { void handleSaveMdEdit(); }}
                          disabled={mdSaving}
                        >
                          {mdSaving ? 'Saving…' : 'Save'}
                        </button>
                        )}
                        <button className={styles.newFileCancel} onClick={handleCancelMdEdit} disabled={mdSaving}>
                          Cancel
                        </button>
                      </div>
                    </div>
                    <textarea
                      className={styles.newFileTextarea}
                      value={mdDraft}
                      onChange={(e) => setMdDraft(e.target.value)}
                      autoFocus
                      spellCheck={false}
                      onKeyDown={(e) => {
                        if ((e.metaKey || e.ctrlKey) && e.key === 's') {
                          e.preventDefault();
                          void handleSaveMdEdit();
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          handleCancelMdEdit();
                        }
                      }}
                    />
                  </div>
                ) : file.ext === 'md' || file.ext === 'mdx' ? (
                  <div className={styles.mdContainer} ref={mdContainerRef}>
                    {showOutline && (
                      <>
                        <div className={styles.outlinePanel} style={{ width: outlineWidth, minWidth: outlineWidth }}>
                          <div className={styles.outlineHeader}>OUTLINE</div>
                          <div className={styles.outlineList}>
                            {extractHeadings(file.content || '').map((h, i) => (
                              <button
                                key={i}
                                className={styles.outlineItem}
                                style={{ paddingLeft: `${(h.level - 1) * 12 + 8}px` }}
                                onClick={() => {
                                  const el = markdownRef.current?.querySelector(`[id="${h.slug}"]`);
                                  // Scroll WITHIN .markdown only (it owns overflow-y: auto —
                                  // .mdContainer, its parent, is overflow:hidden and never
                                  // scrolls itself). Element.scrollIntoView() walks every
                                  // scrollable ancestor, including that hidden one and the
                                  // detail panel above it, and used to drag the whole panel
                                  // upward until the tab bar was pushed off-screen.
                                  scrollIntoContainer(markdownRef.current, el, { block: 'start' });
                                }}
                              >
                                {h.text}
                              </button>
                            ))}
                          </div>
                        </div>
                        <div className={styles.outlineDivider} onMouseDown={onOutlineDividerDown} />
                      </>
                    )}
                    <div className={styles.markdown} ref={markdownRef}>
                      <ReactMarkdown
                        remarkPlugins={[remarkGfm]}
                        rehypePlugins={mdRehypePlugins}
                        components={mdComponents}
                      >
                        {file.content || ''}
                      </ReactMarkdown>
                    </div>
                  </div>
                ) : (file.content || '').split('\n').length > VIRTUALIZE_THRESHOLD ? (
                  <VirtualCodeViewer
                    key={`${file.path}:${refreshNonce}`}
                    content={file.content || ''}
                    filePath={file.path}
                    wordWrap={wordWrap}
                    scrollKey={fileScrollKey}
                    findTerm={findTerm}
                    findCaseSensitive={findCaseSensitive}
                    scrollToLine={findScrollTarget}
                    activeMatch={findActiveMatch}
                  />
                ) : (
                  <div
                    ref={codeViewerRef}
                    className={`${styles.codeLines}${wordWrap ? ` ${styles.codeLinesWrap}` : ''}`}
                  >
                    {(file.content || '').split('\n').map((line, i) => {
                      const lineNum = i + 1;
                      return (
                        <div
                          key={i}
                          id={`fv-line-${lineNum}`}
                          className={styles.codeLine}
                        >
                          <span className={styles.lineNum}>{lineNum}</span>
                          <span className={styles.lineText}>
                            {findTerm
                              ? highlightFindMatches(line, findTerm, findCaseSensitive, findActiveMatch ?? undefined, lineNum)
                              : (line || '\u00A0')}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          </div>{/* end contentCol */}
        </div>{/* end viewerPanel */}
      </div>
      )}{/* end vscodeSplit */}

      {/* Fullscreen file viewer popup — portaled to document.body so it escapes
          the detail panel's transformed/contained ancestors (which otherwise trap
          the fixed overlay below the session tab strip, letting the session
          numbers/labels bleed through at the top). */}
      {showFullscreen && file && createPortal(
        <div className={styles.fullscreenOverlay} onClick={() => setShowFullscreen(false)}>
          <div className={styles.fullscreenModal} onClick={(e) => e.stopPropagation()}>
            <div className={styles.fullscreenHeader}>
              <span className={styles.fullscreenTitle}>{file.name}</span>
              <Tooltip {...tooltips.projFullscreenClose}>
                <button className={styles.fullscreenClose} onClick={() => setShowFullscreen(false)} aria-label={tooltips.projFullscreenClose.label}>
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8">
                    <line x1="3" y1="3" x2="13" y2="13" />
                    <line x1="13" y1="3" x2="3" y2="13" />
                  </svg>
                </button>
              </Tooltip>
            </div>
            <div className={styles.fullscreenBody}>
              {file.sheets && file.sheets.length > 0 ? (
                <ExcelViewer key={file.path} sheets={file.sheets} positionKey={fileScrollKey} />
              ) : isWordExt(file.ext) ? (
                <WordViewer key={file.path} html={file.docHtml} error={file.docError} positionKey={fileScrollKey} />
              ) : file.streamable && file.ext === 'pdf' && file.blobUrl ? (
                <Suspense fallback={<div className={styles.empty}>Loading PDF…</div>}><PdfViewer key={file.path} src={file.blobUrl} name={file.name} positionKey={pdfReadingKey(projectPath, file.path)} /></Suspense>
              ) : file.streamable && file.blobUrl && isImageExt(file.ext) ? (
                <ImageViewer key={file.path} src={file.blobUrl} alt={file.name} filePath={file.path} fullscreen />
              ) : file.streamable && file.blobUrl && (isVideoExt(file.ext) || isAudioExt(file.ext)) ? (
                <MediaViewer key={file.path} file={file} positionKey={fileScrollKey} />
              ) : file.binary ? (
                <div className={styles.empty}>Binary file ({formatSize(file.size)})</div>
              ) : file.ext === 'tex' ? (
                <TexViewer key={file.path} source={file.content || ''} fileKey={file.path} positionKey={fileScrollKey} />
              ) : file.ext === 'md' || file.ext === 'mdx' ? (
                <div className={styles.markdown} ref={markdownFsRef}>
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    rehypePlugins={mdRehypePlugins}
                    components={mdComponents}
                  >
                    {file.content || ''}
                  </ReactMarkdown>
                </div>
              ) : (file.content || '').split('\n').length > VIRTUALIZE_THRESHOLD ? (
                <VirtualCodeViewer content={file.content || ''} filePath={file.path} wordWrap={wordWrap} scrollKey={fileScrollKey} findTerm={findTerm} findCaseSensitive={findCaseSensitive} scrollToLine={findScrollTarget} activeMatch={findActiveMatch} />
              ) : (
                <div ref={codeFsRef} className={`${styles.codeLines}${wordWrap ? ` ${styles.codeLinesWrap}` : ''}`}>
                  {(file.content || '').split('\n').map((line, i) => (
                    <div key={i} id={`fs-line-${i + 1}`} className={styles.codeLine}>
                      <span className={styles.lineNum}>{i + 1}</span>
                      <span className={styles.lineText}>
                        {findTerm
                          ? highlightFindMatches(line, findTerm, findCaseSensitive, findActiveMatch ?? undefined, i + 1)
                          : (line || '\u00A0')}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Context menu */}
      {contextMenu && (
        <>
          <div className={styles.contextMenuBackdrop} onClick={closeContextMenu} />
          <div
            className={styles.contextMenu}
            style={{ left: contextMenu.x, top: contextMenu.y }}
          >
            <button className={styles.contextMenuItem} onClick={handleContextOpen}>
              Open
            </button>
            <button className={styles.contextMenuItem} onClick={handleContextOpenNewTab}>
              Open in new tab
            </button>
            <div className={styles.contextMenuDivider} />
            <button className={`${styles.contextMenuItem} ${styles.contextMenuItemDanger}`} onClick={handleContextDelete}>
              Delete
            </button>
          </div>
        </>
      )}

      {/* Search overlay (fuzzy file name search) */}
      {showSearch && (
        <SearchOverlay
          projectPath={projectPath}
          onSelect={handleSearchSelect}
          onClose={() => setShowSearch(false)}
        />
      )}

      {/* Content search modal (grep across project files) */}
      {showContentSearch && (
        <ContentSearchModal
          projectPath={projectPath}
          onFileOpen={(filePath, line) => {
            loadFile(filePath);
            if (line) {
              pendingScrollLine.current = line;
            }
          }}
          onClose={() => setShowContentSearch(false)}
        />
      )}

      {provider.kind === 'api' && <TrashPanel root={projectPath} onChanged={refreshTree} />}

      {/* Confirm delete dialog */}
      {deleteTarget && (
        <DeleteConfirmOverlay
          toTrash={provider.kind === 'api'}
          target={deleteTarget}
          deleting={deleting}
          onConfirm={handleConfirmDelete}
          onCancel={handleCancelDelete}
        />
      )}
    </div>
  );
}

interface DeleteConfirmOverlayProps {
  target: { relPath: string; name: string; isDir: boolean };
  deleting: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  /** Dec 16 2026: it goes to AASC's trash (this computer's server), not away for good. */
  toTrash?: boolean;
}

function DeleteConfirmOverlay({ target, deleting, onConfirm, onCancel, toTrash = false }: DeleteConfirmOverlayProps) {
  // Keyboard: Enter confirms, Esc cancels.
  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onCancel();
      } else if (e.key === 'Enter' && !deleting) {
        e.stopPropagation();
        onConfirm();
      }
    }
    document.addEventListener('keydown', handleKey, true);
    return () => document.removeEventListener('keydown', handleKey, true);
  }, [deleting, onCancel, onConfirm]);

  return (
    <div className={styles.deleteConfirmOverlay} onClick={onCancel}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Confirm delete"
        className={styles.deleteConfirmPanel}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={styles.deleteConfirmTitle}>
          {toTrash ? `Move ${target.isDir ? 'folder' : 'file'} to the trash?` : `Delete ${target.isDir ? 'folder' : 'file'}?`}
        </div>
        <div className={styles.deleteConfirmBody}>
          <code className={styles.deleteConfirmPath}>{target.relPath}</code>
          {toTrash ? (
            <div className={styles.deleteConfirmWarn}>Restore it from Trash in the toolbar for 30 days.</div>
          ) : target.isDir && (
            <div className={styles.deleteConfirmWarn}>
              This will remove the folder and all its contents.
            </div>
          )}
        </div>
        <div className={styles.deleteConfirmActions}>
          <button
            type="button"
            className={styles.deleteConfirmCancel}
            onClick={onCancel}
            disabled={deleting}
          >
            Cancel
          </button>
          <button
            type="button"
            className={styles.deleteConfirmConfirm}
            onClick={onConfirm}
            disabled={deleting}
            autoFocus
          >
            {toTrash ? (deleting ? 'Moving…' : 'Move to trash') : deleting ? 'Deleting...' : 'Delete'}
          </button>
        </div>
      </div>
    </div>
  );
}
