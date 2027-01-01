import { Suspense, lazy, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  ArrowLeft,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileUp,
  Hand,
  Loader2,
  PanelLeft,
  Plus,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { db, deleteNotebookPageCascade, pdfSourceIdentity, replaceDocumentSource } from '../../db/database';
import {
  createUuid,
  type AnnotationLayerId,
  type BrushType,
  type LayerVisibility,
  type LineStyle,
  type PackAssetRecord,
  type PageOverlayElement,
  type PaperTemplateType,
  type PdfDocumentRecord,
  type SlotConfig,
} from '../../db/types';
import { saveOrShareExportFile } from '../../platform/fileExport';
import { registerBackHandler } from '../../platform/backHandler';
import type { ClassifiedAiError } from '../../services/ai/errorGuard';
import { compressImageFile } from '../../services/image/compress';
import { BRUSH_PRESETS } from './engine/strokeEngine';
import { useI18n } from '../../i18n';
import { DATA_RESTORED_EVENT } from '../../services/snapshots/snapshotService';
import {
  hydratePressureSensitivityFromDb,
  hydrateStylusBarrelActionFromDb,
  loadPressureSensitivity,
  loadStylusBarrelAction,
  persistPressureSensitivity,
  persistStylusBarrelAction,
  type PressureSensitivity,
  type StylusBarrelAction,
  type StylusTempTool,
} from './engine/stylusEngine';
import { usePdfStudioShortcuts } from './hooks/usePdfStudioShortcuts';
import {
  formatShortcutCombo,
  isMacPlatform,
  type PdfShortcutAction,
} from './engine/shortcuts';
import { ShortcutHelpModal } from './components/ShortcutHelpModal';
import {
  STYLUS_EVENT_NAME,
  type NativeStylusEventDetail,
} from '../../platform/stylusBridge';
import {
  hydrateSavedColorsFromDb,
  loadLastBrushColor,
  loadSavedColors,
  persistLastBrushColor,
  persistSavedColors,
} from './engine/colorSystem';
import { restyleSelectedStrokes } from './engine/lassoUtils';
import { getDefaultPdfTool } from './engine/gestureController';
import { FloatingPageNavigator } from './components/FloatingPageNavigator';
import { closePdfDocument, openPdfDocument, pageInfo, readBlobBytes } from './services/pdfRenderer';
import type { OpenPdf } from './hooks/usePdfViewport';
import { useStudioViewport } from './hooks/useStudioViewport';
import { EMPTY_PAGE, usePageSnapshots, type PageSnapshot } from './hooks/usePageSnapshots';
import { DocumentScroller, PdfContinuousReader } from './components/PdfContinuousReader';
import {
  detectDocumentFormat,
  getFormatBadgeClass,
  getFormatLabel,
  validateFileHeader,
} from './services/documentRegistry';
import { parseSpreadsheetDocument } from './services/spreadsheetParser';
import { parseDocxDocument } from './services/docxParser';
import { openPptxController, type PptxController } from './services/pptxParser';
import { parseCbzDocument, parseEbookDocument } from './services/ebookParser';
import { parseLegacyOfficeDocument } from './services/legacyOfficeParser';
import {
  loadHighResImageInfo,
  parseMarkdownDocument,
  parseTextDocument,
} from './services/textAndImageParser';
import { exportCurrentSectionPngSnapshot } from './services/domCapture';
import {
  generateSampleHighResImageDoc,
  generateSampleMarkdownDoc,
  generateSampleWideCsvDoc,
} from './services/sampleDocGenerator';
import { getPaperTemplateLabel } from './services/paperTemplates';
import { PdfDocLibrary, type SampleKind } from './components/PdfDocLibrary';
import { PdfToolbar, type PdfToolMode } from './components/PdfToolbar';
import { PdfCanvasStage } from './components/PdfCanvasStage';
import {
  DocumentBaseLayer,
  type RenderableSectionPayload,
} from './components/DocumentBaseLayer';
import { LassoQuickBar } from './components/LassoQuickBar';
import { PageScratchpadDrawer } from './components/PageScratchpadDrawer';
import { AiCropModal, type CropRectLogical } from './components/AiCropModal';
import { PenDiagnosticsBadge } from './components/PenDiagnosticsBadge';
import {
  createCapacitiveDetectorState,
  createInitialPenDiagnostic,
  feedCapacitiveTouchCheck,
  updatePenDiagnosticSnapshot,
} from './services/penDiagnostics';

const NO_SELECTION: string[] = [];
const LazyPackManagerModal = lazy(() => import('../packs/PackManagerModal'));

interface PdfStudioPageProps {
  isActive?: boolean;
  visionConfig?: SlotConfig;
  activeSolveSlot?: SlotConfig;
  onAiError: (error: ClassifiedAiError) => void;
  onUsageUpdated: () => void;
  onActiveDocChange?: (opened: boolean) => void;
}

export function PdfStudioPage({
  isActive = true,
  visionConfig,
  activeSolveSlot,
  onAiError,
  onUsageUpdated,
  onActiveDocChange,
}: PdfStudioPageProps) {
  const documents = useLiveQuery(
    async () => {
      const all = await db.pdfDocuments.orderBy('updatedAt').reverse().toArray();
      return all.filter((d) => !d.deletedAt);
    },
    [],
    [],
  );

  const betaDiagRow = useLiveQuery(
    () => db.appSettings.get('betaPenDiagnostics'),
    [],
    undefined,
  );
  const betaDiagnosticsEnabled = Boolean(betaDiagRow?.value);

  const [activeDocUuid, setActiveDocUuid] = useState<string | null>(null);
  const activeDoc = documents.find((d) => d.uuid === activeDocUuid) ?? null;
  const activeDocType = activeDoc?.docType ?? 'pdf';
  const isPdf = activeDocType === 'pdf';
  // Non-PDF parsers write their own page count after loading. Only a PDF page
  // count change (e.g. an appended notebook page) should reopen the reader.
  const pdfPageCount = isPdf ? activeDoc?.pageCount : undefined;
  const sourceIdentity = useMemo(() => isPdf && activeDoc
    ? pdfSourceIdentity(db, activeDoc.uuid) : undefined, [activeDoc, isPdf]);
  const isMissingOriginalBlob = Boolean(
    activeDoc && (activeDoc.missingOriginalBlob || !activeDoc.pdfBlob || activeDoc.pdfBlob.size === 0),
  );

  const [book, setBook] = useState<OpenPdf | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  const [showThumbnails, setShowThumbnails] = useState(false);
  const importRef = useRef<{ uuid: string; proxy: PDFDocumentProxy } | null>(null);
  const [sections, setSections] = useState<RenderableSectionPayload[]>([]);
  const [isDocLoading, setIsDocLoading] = useState(false);
  const [pageNumber, setPageNumber] = useState(1);
  const [sectionSize, setBaseSize] = useState({ width: 595, height: 842 });
  const [renderError, setRenderError] = useState('');

  // 工具状态（手机窄屏或未检测到触控笔时默认进入「抓手翻页」模式）
  const hasDetectedStylusRef = useRef(false);
  const [hasDetectedStylus, setHasDetectedStylus] = useState(false);
  const [tool, setTool] = useState<PdfToolMode>(() =>
    typeof window !== 'undefined' ? getDefaultPdfTool(window.innerWidth, false) : 'hand',
  );
  const [brush, setBrush] = useState<BrushType>('fountain');
  const [lineStyle, setLineStyle] = useState<LineStyle>('solid');
  const [penColor, setPenColor] = useState<string>(() => loadLastBrushColor('pen'));
  const [highlighterColor, setHighlighterColor] = useState<string>(() =>
    loadLastBrushColor('highlighter'),
  );
  const [savedColors, setSavedColors] = useState<string[]>(() => loadSavedColors());
  const color = brush === 'highlighter' ? highlighterColor : penColor;
  const handleActiveColorChange = (nextHex: string) => {
    if (brush === 'highlighter') {
      setHighlighterColor(nextHex);
      persistLastBrushColor('highlighter', nextHex);
    } else {
      setPenColor(nextHex);
      persistLastBrushColor('pen', nextHex);
    }
  };
  const handleSavedColorsChange = (next: string[]) => {
    setSavedColors(next);
    persistSavedColors(next);
  };
  useEffect(() => {
    void hydrateSavedColorsFromDb().then((list) => setSavedColors(list));
  }, []);
  const [size, setSize] = useState(BRUSH_PRESETS.fountain.defaultSize);
  const [smoothing, setSmoothing] = useState(0.2);
  const { t } = useI18n();
  const [pressureSensitivity, setPressureSensitivity] = useState<PressureSensitivity>(() =>
    loadPressureSensitivity(),
  );
  const [stylusBarrelAction, setStylusBarrelAction] = useState<StylusBarrelAction>(() =>
    loadStylusBarrelAction(),
  );
  const [stylusTempTool, setStylusTempTool] = useState<StylusTempTool | null>(null);
  const [spacePanActive, setSpacePanActive] = useState(false);
  const [shortcutHelpOpen, setShortcutHelpOpen] = useState(false);
  const [packModalOpen, setPackModalOpen] = useState(false);
  const lastInkBrushRef = useRef<BrushType>('fountain');
  const [stylusPillMsg, setStylusPillMsg] = useState('');
  const stylusPillTimerRef = useRef<number | null>(null);
  const userManuallyDisabledStylusOnlyRef = useRef(false);
  const autoPalmToastShownRef = useRef(false);

  const showStylusPill = (msg: string) => {
    setStylusPillMsg(msg);
    if (stylusPillTimerRef.current !== null) window.clearTimeout(stylusPillTimerRef.current);
    stylusPillTimerRef.current = window.setTimeout(() => {
      setStylusPillMsg('');
      stylusPillTimerRef.current = null;
    }, 1100);
  };

  const handlePressureSensitivityChange = (next: PressureSensitivity) => {
    setPressureSensitivity(next);
    persistPressureSensitivity(next);
  };

  const handleStylusBarrelActionChange = (next: StylusBarrelAction) => {
    setStylusBarrelAction(next);
    persistStylusBarrelAction(next);
  };

  const handleStylusTempToolChange = (
    nextTemp: StylusTempTool | null,
    codeLabel?: string,
  ) => {
    setStylusTempTool(nextTemp);
    if (codeLabel) {
      setDiagSnapshot((prev) =>
        updatePenDiagnosticSnapshot(prev, { lastStylusKeyCode: codeLabel }),
      );
    }
    if (nextTemp === 'eraser') {
      showStylusPill(t('stylus.tempEraser'));
    } else if (nextTemp === 'hand') {
      showStylusPill(t('stylus.tempHand'));
    } else if (nextTemp === 'lasso') {
      showStylusPill(t('stylus.tempLasso'));
    }
  };

  const handleToggleStylusOnlyManual = (next: boolean) => {
    if (!next) {
      userManuallyDisabledStylusOnlyRef.current = true;
      // 手机端默认停留在抓手模式；用户主动切换到「触控均可写」时自动进入书写笔，避免切完模式仍只能拖页写不出字
      setTool((prev) => (prev === 'hand' ? 'pen' : prev));
    } else {
      userManuallyDisabledStylusOnlyRef.current = false;
    }
    setStylusOnlyMode(next);
  };

  const handleStylusDetected = () => {
    hasDetectedStylusRef.current = true;
    setHasDetectedStylus(true);
    if (!stylusOnlyMode && !userManuallyDisabledStylusOnlyRef.current) {
      setStylusOnlyMode(true);
      if (!autoPalmToastShownRef.current) {
        autoPalmToastShownRef.current = true;
        showStylusPill(t('stylus.autoPalmOn'));
      }
    }
  };

  const handleStylusQuickToggle = (keyCodeLabel: string) => {
    setDiagSnapshot((prev) =>
      updatePenDiagnosticSnapshot(prev, { lastStylusKeyCode: keyCodeLabel }),
    );
    setTool((prevTool) => {
      if (prevTool === 'eraser') {
        const brushLabel = BRUSH_PRESETS[brush]?.label ?? '画笔';
        showStylusPill(t('stylus.switchedToPen').replace('{brush}', brushLabel));
        return 'pen';
      }
      setEraserKind('precise');
      showStylusPill(t('stylus.switchedToEraser'));
      return 'eraser';
    });
  };

  useEffect(() => {
    void hydratePressureSensitivityFromDb().then((m) => setPressureSensitivity(m));
    void hydrateStylusBarrelActionFromDb().then((a) => setStylusBarrelAction(a));
  }, []);

  useEffect(() => {
    if (!activeDocUuid || !isActive) return undefined;
    const onNativeStylus = (ev: Event) => {
      const detail = (ev as CustomEvent<NativeStylusEventDetail>).detail;
      if (!detail) return;
      const codeLabel = `${detail.source}:${detail.keyCode}`;
      if (detail.action === 'toggle_eraser' || detail.action === 'eraser_down') {
        handleStylusQuickToggle(codeLabel);
      } else {
        setDiagSnapshot((prev) =>
          updatePenDiagnosticSnapshot(prev, { lastStylusKeyCode: codeLabel }),
        );
      }
    };
    window.addEventListener(STYLUS_EVENT_NAME, onNativeStylus);
    return () => {
      window.removeEventListener(STYLUS_EVENT_NAME, onNativeStylus);
    };
  }, [activeDocUuid, isActive, brush, t]);
  // 画完停顿自动规整几何图形：严格默认关闭！
  const [autoShapeEnabled, setAutoShapeEnabled] = useState(false);
  // 橡皮擦：默认「精准擦除（矢量点段切割）」+ 可调大小（6px–60px）
  const [eraserKind, setEraserKind] = useState<'precise' | 'whole'>('precise');
  const [eraserSize, setEraserSize] = useState(18);
  const [eraserMode, setEraserMode] = useState<'highlighter_only' | 'all'>('all');
  // 手写笔优先（防手掌误触；普通鼠标依然可写，方便电脑验收）
  const [stylusOnlyMode, setStylusOnlyMode] = useState(false);
  // 深色环境纸面柔光轻滤镜（默认关闭，仅作视觉压暗，绝不影响原稿内容、笔迹或导出 PDF）
  const [softPaperDim, setSoftPaperDim] = useState(false);
  const [scratchpadOpen, setScratchpadOpen] = useState(false);
  const [fullTools, setFullTools] = useState(false);

  // 当前页批注与 Undo/Redo 栈
  const [undoStack, setUndoStack] = useState<PageSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<PageSnapshot[]>([]);
  const [selectedStrokeIds, setSelectedStrokeIds] = useState<string[]>([]);

  const [cropRect, setCropRect] = useState<CropRectLogical | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [confirmDeletePage, setConfirmDeletePage] = useState(false);
  const [diagSnapshot, setDiagSnapshot] = useState(createInitialPenDiagnostic);
  const [capState, setCapState] = useState(createCapacitiveDetectorState);

  const baseDomRef = useRef<HTMLDivElement | null>(null);
  const insertImgInputRef = useRef<HTMLInputElement | null>(null);
  const relinkFileInputRef = useRef<HTMLInputElement | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);
  const pptxRef = useRef<PptxController | null>(null);
  const marginRatio = activeDoc?.marginExpansionEnabled ? activeDoc.marginRatio || 0.35 : 0;
  const totalPages = Math.max(1, (isPdf ? book?.proxy.numPages : sections.length) || activeDoc?.pageCount || 1);
  const {
    viewport, scale, setScale, baseSize, fitWidth, zoomAt, zoomAroundViewportCenter,
    baseCanvasRef, scrollContainerRef, stageWrapperRef,
  } = useStudioViewport({
    activeDocUuid, book, isActive, isDocLoading, isMissingOriginalBlob, isPdf,
    pageNumber, setPageNumber, totalPages, sectionSize, marginRatio,
  });
  const annotations = usePageSnapshots(
    isPdf && !book ? undefined : activeDoc?.uuid, book,
    isPdf ? viewport.range.first : pageNumber, isPdf ? viewport.range.last : pageNumber,
    () => setRenderError(t('pdf.inkStorageError')),
  );
  const snapshot = annotations.pages.get(pageNumber);
  const { strokes, tapes, elements } = snapshot ?? EMPTY_PAGE;

  // 通知外壳当前是否已打开具体文档（用于横屏自动收起侧边栏最大化纸面书写宽度）
  useEffect(() => {
    onActiveDocChange?.(Boolean(activeDocUuid));
  }, [activeDocUuid, onActiveDocChange]);

  // 快照或云恢复完成后，主动退出已打开的旧文档并清空撤销栈，防止继续渲染旧缓存
  useEffect(() => {
    const onRestored = () => {
      if (cleanupRef.current) {
        cleanupRef.current();
        cleanupRef.current = null;
      }
      if (pptxRef.current) {
        pptxRef.current.destroy();
        pptxRef.current = null;
      }
      importRef.current = null;
      setBook(null);
      setSections([]);
      setUndoStack([]);
      setRedoStack([]);
      setSelectedStrokeIds([]);
      setRenderError('');
      setActiveDocUuid(null);
      setOpenAttempt((n) => n + 1);
    };
    window.addEventListener(DATA_RESTORED_EVENT, onRestored);
    return () => {
      window.removeEventListener(DATA_RESTORED_EVENT, onRestored);
    };
  }, []);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg((prev) => (prev === msg ? '' : prev));
    }, 5000);
  };

  const handlePdfReadError = () => {
    setBook(null);
    setIsDocLoading(false);
    setRenderError(t('pdf.readError'));
  };

  // 打开任意格式文档
  useEffect(() => {
    setShowThumbnails(false);
    if (activeDocUuid && typeof window !== 'undefined') {
      setTool(getDefaultPdfTool(window.innerWidth, hasDetectedStylusRef.current));
    }
  }, [activeDocUuid]);

  useEffect(() => {
    if (cleanupRef.current) {
      cleanupRef.current();
      cleanupRef.current = null;
    }
    if (pptxRef.current) {
      pptxRef.current.destroy();
      pptxRef.current = null;
    }
    setSections([]);
    setRenderError('');

    setBook(null);
    if (!activeDoc || isMissingOriginalBlob) {
      setIsDocLoading(false);
      return;
    }

    let cancelled = false;
    const docType = activeDoc.docType ?? 'pdf';
    const ext = activeDoc.fileExtension ?? '.pdf';
    setIsDocLoading(true);

    if (docType === 'pdf') {
      const controller = new AbortController();
      let opened: PDFDocumentProxy | null = null;
      const imported = importRef.current;
      importRef.current = null;
      if (imported && imported.uuid !== activeDoc.uuid) closePdfDocument(imported.proxy);
      const load = async () => {
        const proxy = imported?.uuid === activeDoc.uuid
          ? imported.proxy
          : await openPdfDocument(activeDoc.pdfBlob, controller.signal, handlePdfReadError);
        if (cancelled) return closePdfDocument(proxy);
        opened = proxy;
        const initialPage = Math.min(Math.max(1, activeDoc.lastOpenedPage || 1), proxy.numPages);
        const initialSize = pageInfo(await proxy.getPage(initialPage));
        if (cancelled || proxy.loadingTask.destroyed) return;
        setPageNumber(initialPage);
        fitWidth(initialSize.width);
        setBook({ proxy, initialPage, initialSize });
      };
      void load().catch(err => {
        closePdfDocument(opened);
        if (!cancelled) {
          setRenderError(err?.name === 'NotReadableError' ? t('pdf.readError') :
            !navigator.onLine && err instanceof TypeError ? t('offline.needReaders') : t('pdf.importFail'));
        }
      }).finally(() => {
        if (!cancelled) setIsDocLoading(false);
      });
      return () => {
        cancelled = true;
        controller.abort();
        closePdfDocument(opened);
      };
    }

    const loadNonPdf = async () => {
      let nextSections: RenderableSectionPayload[] = [];
      if (docType === 'markdown') {
        const res = await parseMarkdownDocument(activeDoc.pdfBlob);
        nextSections = res.sections.map((s) => ({
          kind: 'markdown',
          label: s.label,
          width: s.width,
          height: s.height,
          textContent: s.content,
        }));
      } else if (docType === 'text') {
        const res = await parseTextDocument(activeDoc.pdfBlob);
        nextSections = res.sections.map((s) => ({
          kind: 'text',
          label: s.label,
          width: s.width,
          height: s.height,
          textContent: s.content,
        }));
      } else if (docType === 'image') {
        const info = await loadHighResImageInfo(activeDoc.pdfBlob);
        cleanupRef.current = () => URL.revokeObjectURL(info.objectUrl);
        nextSections = [
          {
            kind: 'image',
            label: `原图 ${info.naturalWidth}×${info.naturalHeight}`,
            width: info.logicalWidth,
            height: info.logicalHeight,
            imageUrl: info.objectUrl,
          },
        ];
      } else if (docType === 'excel') {
        const res = await parseSpreadsheetDocument(activeDoc.pdfBlob, ext);
        nextSections = res.sections.map((s) => ({
          kind: 'spreadsheet',
          label: s.label,
          width: s.lockedWidth,
          height: s.height,
          spreadsheet: s,
        }));
        if (res.encoding && res.encoding !== 'utf-8' && res.encoding !== 'utf-8-bom') {
          showToast(`已自动识别中文编码（${res.encoding.toUpperCase()}）防止表格乱码。`);
        }
      } else if (docType === 'word') {
        const res = await parseDocxDocument(activeDoc.pdfBlob);
        nextSections = res.sections.map((s) => ({
          kind: 'docx',
          label: s.label,
          width: s.width,
          height: s.height,
          html: s.html,
          styleCss: s.styleCss,
          offsetY: s.offsetY,
        }));
      } else if (docType === 'ppt') {
        const ctrl = await openPptxController(activeDoc.pdfBlob);
        pptxRef.current = ctrl;
        nextSections = Array.from({ length: ctrl.slideCount }, (_, idx) => ({
          kind: 'pptx',
          label: `第 ${idx + 1} 页`,
          width: ctrl.width,
          height: ctrl.height,
          pptxController: ctrl,
          pptxSlideIndex: idx,
        }));
      } else if (docType === 'comic') {
        const res = await parseCbzDocument(activeDoc.pdfBlob);
        cleanupRef.current = res.cleanup;
        nextSections = res.sections.map((s) => ({
          kind: 'image',
          label: s.label,
          width: s.width,
          height: s.height,
          imageUrl: s.imageUrl,
        }));
      } else if (docType === 'ebook') {
        const res = await parseEbookDocument(activeDoc.pdfBlob, activeDoc.fileName, ext);
        cleanupRef.current = res.cleanup;
        nextSections = res.sections.map((s) => ({
          kind: s.kind === 'image' ? 'image' : 'ebook_html',
          label: s.label,
          width: s.width,
          height: s.height,
          html: s.html,
          imageUrl: s.imageUrl,
          offsetY: s.offsetY,
        }));
      } else if (docType === 'legacy_office') {
        const res = await parseLegacyOfficeDocument(
          activeDoc.pdfBlob,
          activeDoc.fileName,
          ext,
        );
        nextSections = res.sections.map((s) => ({
          kind: 'legacy_svg',
          label: s.label,
          width: s.width,
          height: s.height,
          html: s.svgHtml,
        }));
      }

      if (cancelled) return;
      setSections(nextSections);
      const safePage = Math.min(
        Math.max(1, activeDoc.lastOpenedPage || 1),
        Math.max(1, nextSections.length),
      );
      setPageNumber(safePage);
      const targetSec = nextSections[safePage - 1];
      if (targetSec) {
        setBaseSize({ width: targetSec.width, height: targetSec.height });
        fitWidth(targetSec.width);
      }
      // 同步回填最新页数与章节名称
      if (activeDoc.id !== undefined) {
        await db.pdfDocuments.update(activeDoc.id, {
          pageCount: Math.max(1, nextSections.length),
          sectionLabels: nextSections.map((s) => s.label),
          sectionWidths: nextSections.map((s) => s.width),
          lockedBaseWidth: targetSec?.width ?? activeDoc.lockedBaseWidth,
        });
      }
    };

    void loadNonPdf()
      .catch((err) => {
        if (!cancelled) {
          setRenderError(
            err instanceof Error ? err.message : '文档打开失败，请确认文件未损坏。',
          );
        }
      })
      .finally(() => {
        if (!cancelled) setIsDocLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [sourceIdentity, activeDoc?.uuid, activeDocType, activeDoc?.fileSizeKB, activeDoc?.pdfBlob?.size,
    isMissingOriginalBlob, pdfPageCount, openAttempt, fitWidth]);

  const currentSection = useMemo(
    () => (!isPdf ? sections[pageNumber - 1] ?? null : null),
    [isPdf, sections, pageNumber],
  );

  // 非 PDF 切换分页/工作表时同步更新锁定逻辑宽高
  useEffect(() => {
    if (!currentSection) return;
    setBaseSize({ width: currentSection.width, height: currentSection.height });
  }, [currentSection]);

  useLayoutEffect(() => {
    setUndoStack([]);
    setRedoStack([]);
    setSelectedStrokeIds([]);
    setConfirmDeletePage(false);
  }, [activeDoc?.uuid, book, pageNumber]);

  // Coalesce a scrollbar drag into one position write. Flush on close, even for a quick jump.
  const position = useRef<{ id: number; page: number } | null>(null);
  const savePosition = () => {
    const pending = position.current;
    position.current = null;
    if (pending) void db.pdfDocuments.update(pending.id, {
      lastOpenedPage: pending.page, updatedAt: Date.now(),
    }).catch(() => {});
  };
  useEffect(() => () => savePosition(), [activeDoc?.uuid]);
  useEffect(() => {
    if (activeDoc?.id === undefined || isDocLoading || (isPdf && !book)) return;
    position.current = { id: activeDoc.id, page: pageNumber };
    const timer = window.setTimeout(savePosition, 250);
    return () => window.clearTimeout(timer);
  }, [activeDoc?.id, pageNumber, book, isDocLoading, isPdf]);

  const commitSnapshot = (next: PageSnapshot, page = pageNumber) => {
    const previous = annotations.pages.get(page);
    if (!previous) return;
    setUndoStack(prev => [...prev.slice(-39), previous]);
    setRedoStack([]);
    annotations.update(page, next);
  };

  const handleUndo = () => {
    if (!snapshot || undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack(u => u.slice(0, -1));
    setRedoStack(r => [...r, snapshot]);
    setSelectedStrokeIds([]);
    annotations.update(pageNumber, prev);
  };

  const handleRedo = () => {
    if (!snapshot || redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack(r => r.slice(0, -1));
    setUndoStack(u => [...u, snapshot]);
    setSelectedStrokeIds([]);
    annotations.update(pageNumber, next);
  };

  const handleToggleBetaDiagnostics = (next: boolean) => {
    void db.appSettings.put({ key: 'betaPenDiagnostics', value: next });
  };

  const handleRelinkOriginalFile = async (file: File) => {
    if (!activeDoc || activeDoc.id === undefined) return;
    const detected = detectDocumentFormat(file.name, file.type);
    const bytes = new Uint8Array(await readBlobBytes(file.slice(0, 1024)));
    const headerCheck = validateFileHeader(bytes, detected.docType, detected.fileExtension);
    if (!headerCheck.ok) {
      showToast(headerCheck.reason ?? '所选文件校验未通过，请重新选择正确的原文档。');
      return;
    }
    await replaceDocumentSource(activeDoc.id, {
      pdfBlob: file,
      fileName: file.name,
      fileSizeKB: Math.max(1, Math.round(file.size / 1024)),
      fileExtension: detected.fileExtension,
      mimeType: file.type || detected.defaultMimeType,
      missingOriginalBlob: false,
      updatedAt: Date.now(),
      syncStatus: 'local',
    });
    showToast('已重新关联本地原文件，原有笔记与批注已立刻归位！');
  };

  const handleBrushChange = (nextBrush: BrushType) => {
    if (nextBrush !== 'highlighter') {
      lastInkBrushRef.current = nextBrush;
    }
    setBrush(nextBrush);
    const preset = BRUSH_PRESETS[nextBrush];
    setSize(preset.defaultSize);
    // 钢笔系与荧光笔各自独立记忆上次使用的颜色，切换不互相覆盖
    setTool('pen');
  };

  const handleImportFile = async (file: File) => {
    const info = detectDocumentFormat(file.name, file.type);
    const buffer = await readBlobBytes(file.slice(0, 1024));
    const headerCheck = validateFileHeader(
      new Uint8Array(buffer),
      info.docType,
      info.fileExtension,
    );
    if (!headerCheck.ok) {
      throw new Error(headerCheck.reason || '文件校验未通过。');
    }

    const blob = file.slice(0, file.size, file.type || info.defaultMimeType);
    const proxy = info.docType === 'pdf' ? await openPdfDocument(blob, undefined, handlePdfReadError) : null;
    const pageCount = proxy?.numPages ?? 1;
    const lockedBaseWidth = info.defaultLockedWidth;

    const now = Date.now();
    const record: PdfDocumentRecord = {
      uuid: createUuid(),
      title: file.name.replace(/\.[^.]+$/, '') || file.name,
      fileName: file.name,
      pageCount,
      fileSizeKB: Math.max(1, Math.round(file.size / 1024)),
      pdfBlob: blob,
      lastOpenedPage: 1,
      marginExpansionEnabled: false,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
      docType: info.docType,
      fileExtension: info.fileExtension,
      mimeType: file.type || info.defaultMimeType,
      subject: '未分类',
      tags: [],
      lockedBaseWidth,
      isExperimental: info.isExperimental,
    };
    if (proxy) importRef.current = { uuid: record.uuid, proxy };
    try {
      await saveAndOpen(record);
    } catch (error) {
      importRef.current = null;
      closePdfDocument(proxy);
      throw error;
    }
  };

  const saveAndOpen = async (record: PdfDocumentRecord) => {
    // A private WebKit store can reject a Blob. Publish to the live library only
    // after IndexedDB commits, never through Dexie's optimistic auto-key cache.
    try {
      await db.transaction('rw', db.pdfDocuments, () => db.pdfDocuments.add(record));
    } catch (error) {
      if (error instanceof Error && ['UnknownError', 'QuotaExceededError', 'DataCloneError'].includes(error.name)) {
        throw new Error(t('offline.noStorage'));
      }
      throw error;
    }
    setActiveDocUuid(record.uuid);
  };

  const handleGenerateSample = async (kind: SampleKind) => {
    const now = Date.now();
    if (kind === 'pdf') {
      const { generateSampleMathPdfBlob } = await import('./services/pdfSampleGenerator');
      const sample = await generateSampleMathPdfBlob();
      const record: PdfDocumentRecord = {
        uuid: createUuid(),
        title: sample.title,
        fileName: sample.fileName,
        pageCount: sample.pageCount,
        fileSizeKB: sample.fileSizeKB,
        pdfBlob: sample.blob,
        lastOpenedPage: 1,
        marginExpansionEnabled: false,
        marginRatio: 0.35,
        layerVisibility: { base: true, lecture: true, review: true },
        activeLayer: 'lecture',
        createdAt: now,
        updatedAt: now,
        syncStatus: 'local',
        deletedAt: null,
        docType: 'pdf',
        fileExtension: '.pdf',
        mimeType: 'application/pdf',
        subject: '高等数学',
        tags: ['示例', 'PDF'],
        lockedBaseWidth: 595,
        isExperimental: false,
      };
      await saveAndOpen(record);
      return;
    }

    const gen =
      kind === 'markdown'
        ? generateSampleMarkdownDoc()
        : kind === 'csv'
          ? generateSampleWideCsvDoc()
          : await generateSampleHighResImageDoc();

    const record: PdfDocumentRecord = {
      uuid: createUuid(),
      title: gen.title,
      fileName: gen.fileName,
      pageCount: gen.pageCount,
      fileSizeKB: Math.max(1, Math.round(gen.blob.size / 1024)),
      pdfBlob: gen.blob,
      lastOpenedPage: 1,
      marginExpansionEnabled: false,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
      docType: gen.docType,
      fileExtension: gen.fileExtension,
      mimeType: gen.mimeType,
      subject: gen.subject,
      tags: gen.tags,
      lockedBaseWidth: gen.lockedBaseWidth,
      sectionLabels: gen.sectionLabels,
      isExperimental: false,
    };
    await saveAndOpen(record);
  };

  const updateActiveDoc = async (patch: Partial<PdfDocumentRecord>) => {
    if (!activeDoc || activeDoc.id === undefined) return;
    await db.pdfDocuments.update(activeDoc.id, { ...patch, updatedAt: Date.now() });
  };

  const handleTapeAction = (action: 'reveal_all' | 'cover_all' | 'clear_all') => {
    if (action === 'clear_all') {
      commitSnapshot({ strokes, tapes: [], elements });
      showToast('已清除本页全部胶带遮罩。');
    } else {
      const revealed = action === 'reveal_all';
      commitSnapshot({
        strokes,
        tapes: tapes.map((t) => ({ ...t, revealed })),
        elements,
      });
    }
  };

  const handleAddTextBoxAt = (x: number, y: number, page: number) => {
    const original = annotations.pages.get(page);
    if (!activeDoc || !original) return;
    const newEl: PageOverlayElement = {
      id: createUuid(),
      kind: 'text',
      layerId: activeDoc.activeLayer,
      x,
      y,
      width: 190,
      height: 76,
      locked: false,
      text: '输入中文批注',
      fontSize: 14,
      color: '#1F2937',
      bgColor: 'rgba(255,255,255,0.94)',
      createdAt: Date.now(),
    };
    commitSnapshot({ ...original, elements: [...original.elements, newEl] }, page);
  };

  const handleInsertImage = async (file: File) => {
    if (!activeDoc) return;
    const compressed = await compressImageFile(file, { maxLongEdge: 1200, quality: 0.85 });
    const aspect = compressed.height / Math.max(1, compressed.width);
    const w = Math.min(220, baseSize.width * 0.45);
    const h = Math.max(60, w * aspect);
    const newEl: PageOverlayElement = {
      id: createUuid(),
      kind: 'image',
      layerId: activeDoc.activeLayer,
      x: Math.max(20, (baseSize.width - w) / 2),
      y: 80,
      width: w,
      height: h,
      locked: false,
      imageDataUrl: compressed.dataUrl,
      createdAt: Date.now(),
    };
    commitSnapshot({ strokes, tapes, elements: [...elements, newEl] });
    showToast('已插入图片，点击右上角「锁定」可防写字误拖走。');
  };

  const handleInsertPackSticker = async (asset: PackAssetRecord) => {
    if (!activeDoc) return;
    try {
      const { rasterizeAssetToPngDataUrl } = await import('../../services/packs/rasterize');
      const raster = await rasterizeAssetToPngDataUrl(asset, { maxLongEdge: 1200 });
      const aspect = raster.height / Math.max(1, raster.width);
      const w = Math.min(200, baseSize.width * 0.4);
      const h = Math.max(48, w * aspect);
      const newEl: PageOverlayElement = {
        id: createUuid(),
        kind: 'image',
        layerId: activeDoc.activeLayer,
        x: Math.max(20, (baseSize.width - w) / 2),
        y: 80,
        width: w,
        height: h,
        locked: false,
        imageDataUrl: raster.dataUrl,
        createdAt: Date.now(),
      };
      commitSnapshot({ strokes, tapes, elements: [...elements, newEl] });
      showToast(t('pack.stickerInserted'));
    } catch {
      showToast(t('pack.err.invalid_signature'));
    }
  };

  const handleUpdateElement = (page: number, id: string, patch: Partial<PageOverlayElement>) => {
    const original = annotations.pages.get(page);
    if (!original) return;
    const next = original.elements.map(el => el.id === id ? { ...el, ...patch } : el);
    // Dragging is transient until pointerup. Text edits are saved against their own page.
    annotations.update(page, { ...original, elements: next }, patch.text !== undefined);
  };

  // 安卓系统返回键 / 侧滑手势：仅在文档页当前可见时生效，避免切页保活后截胡返回键
  useEffect(() => {
    if (!isActive || !activeDocUuid) return undefined;
    return registerBackHandler(() => {
      if (shortcutHelpOpen) {
        setShortcutHelpOpen(false);
        return true;
      }
      if (cropRect) {
        setCropRect(null);
        return true;
      }
      if (showThumbnails) {
        setShowThumbnails(false);
        return true;
      }
      if (scratchpadOpen) {
        setScratchpadOpen(false);
        return true;
      }
      setActiveDocUuid(null);
      return true;
    });
  }, [isActive, activeDocUuid, shortcutHelpOpen, cropRect, scratchpadOpen, showThumbnails]);

  // 关闭文档或切离页面时清理临时快捷键状态
  useEffect(() => {
    if (!isActive || !activeDocUuid) {
      setSpacePanActive(false);
      setStylusTempTool(null);
      setShortcutHelpOpen(false);
    }
  }, [isActive, activeDocUuid]);

  const effectiveTool: PdfToolMode = spacePanActive ? 'hand' : (stylusTempTool ?? tool);

  const handleShortcutAction = (action: PdfShortcutAction) => {
    switch (action) {
      case 'tool_lasso':
        setTool('lasso');
        break;
      case 'tool_pen':
        if (brush === 'highlighter') {
          handleBrushChange(lastInkBrushRef.current);
        } else {
          setTool('pen');
        }
        break;
      case 'tool_highlighter':
        handleBrushChange('highlighter');
        break;
      case 'tool_eraser':
        setTool('eraser');
        break;
      case 'tool_shape':
        if (tool !== 'pen') {
          if (brush === 'highlighter') {
            handleBrushChange(lastInkBrushRef.current);
          } else {
            setTool('pen');
          }
          setAutoShapeEnabled(true);
          showStylusPill(t('shortcuts.shapeEnabled'));
        } else {
          setAutoShapeEnabled((prev) => {
            const next = !prev;
            showStylusPill(next ? t('shortcuts.shapeEnabled') : t('shortcuts.shapeDisabled'));
            return next;
          });
        }
        break;
      case 'tool_text':
        setTool('text');
        break;
      case 'undo':
        handleUndo();
        break;
      case 'redo':
        handleRedo();
        break;
      case 'zoom_in':
        zoomAroundViewportCenter(scale + 0.15);
        break;
      case 'zoom_out':
        zoomAroundViewportCenter(scale - 0.15);
        break;
      case 'zoom_fit':
        fitWidth();
        break;
      case 'size_decrease':
        if (effectiveTool === 'eraser') {
          setEraserSize((prev) => Math.max(6, prev - 4));
        } else {
          const step = brush === 'highlighter' ? 2 : 0.5;
          setSize((prev) => Math.max(1, Number((prev - step).toFixed(1))));
        }
        break;
      case 'size_increase':
        if (effectiveTool === 'eraser') {
          setEraserSize((prev) => Math.min(60, prev + 4));
        } else {
          const step = brush === 'highlighter' ? 2 : 0.5;
          const maxSize = brush === 'highlighter' ? 32 : 16;
          setSize((prev) => Math.min(maxSize, Number((prev + step).toFixed(1))));
        }
        break;
      case 'prev_page':
        viewport.jump(Math.max(1, pageNumber - 1));
        break;
      case 'next_page':
        viewport.jump(Math.min(totalPages, pageNumber + 1));
        break;
      case 'toggle_help':
        setShortcutHelpOpen((v) => !v);
        break;
      case 'close_help':
        setShortcutHelpOpen(false);
        break;
      case 'exit_edit':
      case 'prevent_save':
        break;
    }
  };

  usePdfStudioShortcuts({
    enabled: isActive && Boolean(activeDoc),
    helpOpen: shortcutHelpOpen,
    otherModalOpen: Boolean(cropRect),
    hasSelection: selectedStrokeIds.length > 0,
    onAction: handleShortcutAction,
    onSpacePanChange: setSpacePanActive,
  });

  const handleExportPdf = async () => {
    if (!activeDoc || !isPdf) return;
    setIsExporting(true);
    try {
      const { exportAnnotatedPdf } = await import('./services/pdfExporter');
      const result = await exportAnnotatedPdf({ doc: activeDoc });
      const blob = new Blob([result.bytes.slice().buffer], { type: 'application/pdf' });
      const exported = await saveOrShareExportFile({
        blob,
        fileName: result.fileName,
        mimeType: 'application/pdf',
        shareTitle: result.fileName,
      });
      const baseTip = result.skippedMarginStrokes
        ? `已导出 ${result.fileName}。留白区笔迹仍安全保留在工作台内。`
        : `已成功导出带批注 PDF：${result.fileName}（共 ${result.exportedPages} 页）。`;
      showToast(exported.notice ?? baseTip);
    } catch (err) {
      showToast(err instanceof Error ? `导出失败：${err.message}` : '导出 PDF 失败');
    } finally {
      setIsExporting(false);
    }
  };

  const handleExportPngSnapshot = async () => {
    if (!activeDoc || isPdf) return;
    setIsExporting(true);
    try {
      const sectionLabel = currentSection?.label || `第 ${pageNumber} 页`;
      const marginPx = activeDoc.marginExpansionEnabled
        ? Math.round(baseSize.width * (activeDoc.marginRatio || 0.35))
        : 0;
      const res = await exportCurrentSectionPngSnapshot({
        title: activeDoc.title,
        sectionLabel,
        baseDomElement: baseDomRef.current,
        baseWidth: baseSize.width,
        baseHeight: baseSize.height,
        marginPx,
        strokes,
        tapes,
        elements,
        layerVisibility: activeDoc.layerVisibility,
      });
      showToast(
        res.warning
          ? `已导出快照 ${res.fileName}（提示：${res.warning}）`
          : `已导出高清批注快照：${res.fileName}`,
      );
    } catch (err) {
      showToast(err instanceof Error ? `导出快照失败：${err.message}` : '导出快照失败');
    } finally {
      setIsExporting(false);
    }
  };

  const buildNotebookLabels = (pageCount: number, hasCover?: boolean) =>
    Array.from({ length: pageCount }, (_, i) =>
      hasCover && i === 0
        ? t('pack.pageCoverLabel')
        : t('pdf.pageLabel', { page: hasCover ? i : i + 1 }),
    );

  const handleCreateNotebook = async (params: {
    title: string;
    subject: string;
    template: PaperTemplateType;
    initialPages: number;
    templateAsset?: PackAssetRecord | null;
    coverAsset?: PackAssetRecord | null;
  }) => {
    let generated: {
      blob: Blob;
      pageCount: number;
      fileSizeKB: number;
      sectionLabels: string[];
    };
    const isImageTemplate = Boolean(params.templateAsset && !params.templateAsset.builtinTemplate);
    const hasCover = Boolean(params.coverAsset);
    let effectiveTemplate: PaperTemplateType | undefined = isImageTemplate
      ? undefined
      : params.template;

    if (params.templateAsset || params.coverAsset) {
      const { createNotebookWithPackAssets } = await import('../../services/packs/rasterize');
      const res = await createNotebookWithPackAssets({
        baseTemplate: params.template,
        templateAsset: params.templateAsset,
        coverAsset: params.coverAsset,
        initialPages: params.initialPages,
      });
      generated = res;
      if (!isImageTemplate) {
        effectiveTemplate = res.effectiveTemplate;
      }
    } else {
      const { createNotebookPdfBlob } = await import('./services/notebookGenerator');
      generated = await createNotebookPdfBlob(params.template, params.initialPages);
    }

    const templateLabel = isImageTemplate
      ? params.templateAsset!.name
      : getPaperTemplateLabel(effectiveTemplate);
    const now = Date.now();
    const record: PdfDocumentRecord = {
      uuid: createUuid(),
      title: params.title,
      fileName: `${params.title.replace(/[\\/:*?"<>|]/g, '_')}.pdf`,
      pageCount: generated.pageCount,
      fileSizeKB: generated.fileSizeKB,
      pdfBlob: generated.blob,
      lastOpenedPage: 1,
      marginExpansionEnabled: false,
      marginRatio: 0.35,
      layerVisibility: { base: true, lecture: true, review: true },
      activeLayer: 'lecture',
      createdAt: now,
      updatedAt: now,
      syncStatus: 'local',
      deletedAt: null,
      docType: 'pdf',
      fileExtension: '.pdf',
      mimeType: 'application/pdf',
      subject: params.subject,
      tags: [t('pdf.notebookTag'), ...(templateLabel ? [templateLabel] : [])],
      lockedBaseWidth: 595,
      sectionLabels: generated.sectionLabels,
      isExperimental: false,
      ...(effectiveTemplate ? { notebookTemplate: effectiveTemplate } : {}),
      ...(hasCover ? { hasNotebookCover: true } : {}),
      ...(isImageTemplate
        ? {
            notebookTemplateIsImage: true,
            notebookTemplateLabel: params.templateAsset!.name,
          }
        : {}),
    };
    await saveAndOpen(record);
  };

  const handleAppendNotebookPage = async () => {
    if (
      !activeDoc ||
      (!activeDoc.notebookTemplate && !activeDoc.notebookTemplateIsImage) ||
      activeDoc.id === undefined
    ) {
      return;
    }
    try {
      const { appendNotebookPageFromPdfBlob } = await import('./services/notebookGenerator');
      const res = await appendNotebookPageFromPdfBlob(activeDoc.pdfBlob, {
        template: activeDoc.notebookTemplate,
        isImageTemplate: activeDoc.notebookTemplateIsImage,
        hasCover: activeDoc.hasNotebookCover,
      });
      const labels = buildNotebookLabels(res.pageCount, activeDoc.hasNotebookCover);
      position.current = null;
      await replaceDocumentSource(activeDoc.id, {
        pdfBlob: res.blob,
        pageCount: res.pageCount,
        fileSizeKB: res.fileSizeKB,
        sectionLabels: labels,
        lastOpenedPage: res.pageCount,
        updatedAt: Date.now(),
        syncStatus: 'local',
      });
      setPageNumber(res.pageCount);
      if (res.fallbackUsed) {
        showToast(t('pdf.appendCoverOnlyFallback'));
      } else {
        const tplName = activeDoc.notebookTemplateIsImage
          ? activeDoc.notebookTemplateLabel || t('pack.kind.template')
          : getPaperTemplateLabel(activeDoc.notebookTemplate);
        showToast(t('pdf.appendPageDone', { page: res.pageCount, tpl: tplName }));
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('pdf.createNotebookFail'));
    }
  };

  const handleDeleteCurrentNotebookPage = async () => {
    if (!activeDoc || (!activeDoc.notebookTemplate && !activeDoc.notebookTemplateIsImage)) return;
    setConfirmDeletePage(false);
    try {
      const { removeNotebookPageBlob } = await import('./services/notebookGenerator');
      const res = await removeNotebookPageBlob(activeDoc.pdfBlob, pageNumber - 1);
      const nextHasCover = Boolean(activeDoc.hasNotebookCover && pageNumber !== 1);
      const labels = buildNotebookLabels(res.pageCount, nextHasCover);
      savePosition();
      await deleteNotebookPageCascade({
        docUuid: activeDoc.uuid,
        deletedPageNumber: pageNumber,
        updatedBlob: res.blob,
        nextPageCount: res.pageCount,
        nextFileSizeKB: res.fileSizeKB,
        nextSectionLabels: labels,
      });
      if (activeDoc.hasNotebookCover && pageNumber === 1 && activeDoc.id !== undefined) {
        await db.pdfDocuments.update(activeDoc.id, { hasNotebookCover: false });
      }
      setPageNumber((p) => Math.min(p, res.pageCount));
      showToast(`已删除第 ${pageNumber} 页，后续页面批注已自动对齐。`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '删页失败');
    }
  };

  if (!activeDoc) {
    return (
      <PdfDocLibrary
        documents={documents}
        onImportFile={handleImportFile}
        onGenerateSample={handleGenerateSample}
        onCreateNotebook={handleCreateNotebook}
        onOpenDocument={(doc) => setActiveDocUuid(doc.uuid)}
      />
    );
  }

  const pageLabel = t('pdf.pageLabel', { page: pageNumber });
  const currentSectionLabel = isPdf ? pageLabel : currentSection?.label || pageLabel;
  const sectionLabels = sections.length > 0
    ? sections.map(section => section.label) : activeDoc.sectionLabels ?? [pageLabel];

  const renderStage = (page: number, sizeAtPage: { width: number; height: number }) => {
    const ink = annotations.pages.get(page);
    if (!ink) return null;
    const { strokes, tapes, elements } = ink;
    return (
      <PdfCanvasStage
        baseCanvasRef={baseCanvasRef}
        scrollContainerRef={scrollContainerRef}
        overlayOnly={isPdf}
        stageWrapperRef={isPdf ? undefined : stageWrapperRef}
        softPaperDim={softPaperDim && !isPdf}
        customBaseLayer={
          !isPdf && currentSection ? (
            <DocumentBaseLayer
              section={currentSection}
              scale={scale}
              baseDomRef={baseDomRef}
              opacity={activeDoc.layerVisibility.base ? 1 : 0.08}
            />
          ) : undefined
        }
        baseWidth={sizeAtPage.width}
        baseHeight={sizeAtPage.height}
        scale={scale}
        onScaleChange={isPdf ? zoomAt : setScale}
        marginExpanded={activeDoc.marginExpansionEnabled}
        marginRatio={activeDoc.marginRatio || 0.35}
        tool={tool}
        brush={brush}
        lineStyle={lineStyle}
        color={color}
        size={size}
        smoothing={smoothing}
        pressureSensitivity={pressureSensitivity}
        stylusBarrelAction={stylusBarrelAction}
        isSpacePanActive={spacePanActive}
        autoShapeEnabled={autoShapeEnabled}
        eraserKind={eraserKind}
        eraserSize={eraserSize}
        eraserMode={eraserMode}
        isActive={isActive}
        stylusOnlyMode={stylusOnlyMode}
        hasDetectedStylus={hasDetectedStylus}
        betaDiagnosticsEnabled={betaDiagnosticsEnabled}
        onDiagnosticSample={(sample) =>
          setDiagSnapshot((prev) => updatePenDiagnosticSnapshot(prev, sample))
        }
        onStylusDetected={handleStylusDetected}
        onStylusAutoSwitchToPen={() => setTool('pen')}
        onStylusQuickToggle={handleStylusQuickToggle}
        onStylusTempToolChange={handleStylusTempToolChange}
        onCapacitiveTouchEvent={(ev) => {
          if (ev.pointerType === 'pen') {
            hasDetectedStylusRef.current = true;
            setHasDetectedStylus(true);
          }
          setCapState((prev) =>
            feedCapacitiveTouchCheck(prev, { ...ev, stylusOnlyMode }),
          );
        }}
        activeLayer={activeDoc.activeLayer}
        layerVisibility={activeDoc.layerVisibility}
        strokes={strokes}
        tapes={tapes}
        elements={elements}
        selectedStrokeIds={page === pageNumber ? selectedStrokeIds : NO_SELECTION}
        onSelectedStrokeIdsChange={setSelectedStrokeIds}
        onCommitStrokes={(next) => commitSnapshot({ strokes: next, tapes, elements }, page)}
        onCommitTapes={(next) => commitSnapshot({ strokes, tapes: next, elements }, page)}
        onUpdateElement={(id, patch) => handleUpdateElement(page, id, patch)}
        onCommitElements={(next) => commitSnapshot({ strokes, tapes, elements: next }, page)}
        onAddTextBoxAt={(x, y) => handleAddTextBoxAt(x, y, page)}
        onCropComplete={setCropRect}
      />
    );
  };

  return (
    <div className="folio-editor mx-auto flex max-w-[1600px] flex-col gap-3"
      data-pdf-reader={isPdf || undefined}
      data-tools={fullTools ? 'full' : 'compact'}>
      {/* 顶部文档条 + 章节/工作表翻页缩放 */}
      <div className="folio-editor-header folio-card flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] px-3.5 py-2.5 shadow-xs">
        <div className="folio-title-row flex min-w-0 items-center gap-2">
          <button
            type="button"
            aria-label={t('pdf.backToShelf')}
            onClick={() => setActiveDocUuid(null)}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-2.5 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--surface-hover-strong)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            <span>{t('pdf.backToShelf')}</span>
          </button>
          {book && (
            <button type="button" aria-label={t('pdf.thumbnails')} title={t('pdf.thumbnails')}
              aria-controls="pdf-thumbnails" aria-expanded={showThumbnails}
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${showThumbnails
                ? 'bg-[var(--accent-container)] text-[var(--accent-on-container)]'
                : 'bg-[var(--surface-hover)] text-[var(--text-primary)] hover:bg-[var(--surface-hover-strong)]'}`}
              onClick={() => setShowThumbnails(open => !open)}>
              <PanelLeft size={17} />
            </button>
          )}
          <span
            className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${getFormatBadgeClass(activeDocType)}`}
          >
            {getFormatLabel(activeDocType)}
          </span>
          {activeDoc.isExperimental && (
            <span className="shrink-0 rounded-md bg-[var(--sem-warn-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--sem-warn-fg)] ring-1 ring-[#F2D29B]">
              实验性预览
            </span>
          )}
          {activeDoc.notebookTemplateIsImage ? (
            <span className="shrink-0 rounded-md bg-[var(--accent-container)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)] ring-1 ring-[#C7DBD4]">
              {activeDoc.notebookTemplateLabel || t('pack.kind.template')}
            </span>
          ) : activeDoc.notebookTemplate ? (
            <span className="shrink-0 rounded-md bg-[var(--accent-container)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent-on-container)] ring-1 ring-[#C7DBD4]">
              {getPaperTemplateLabel(activeDoc.notebookTemplate)}
            </span>
          ) : null}
          <h1 className="truncate text-sm font-semibold text-[var(--text-primary)] sm:text-base">
            {activeDoc.title}
          </h1>
          <button type="button" className="folio-tools-toggle shrink-0 items-center gap-1 rounded-full bg-[var(--accent-container)] px-3 text-xs font-medium text-[var(--accent-on-container)]"
            aria-expanded={fullTools} aria-controls="document-controls annotation-tools"
            onClick={() => setFullTools(v => !v)}>
            {fullTools ? t('pdf.lessTools') : t('pdf.moreTools')}
            {fullTools ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>

        <div id="document-controls" className="folio-secondary flex flex-wrap items-center gap-2 text-xs">
          {(activeDoc.notebookTemplate || activeDoc.notebookTemplateIsImage) && (
            <div className="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => void handleAppendNotebookPage()}
                className="inline-flex items-center gap-1 rounded-xl border border-[var(--accent-primary)]/30 bg-[var(--accent-container)] px-2.5 py-1.5 font-medium text-[var(--accent-on-container)] hover:bg-[var(--surface-hover-strong)]"
              >
                <Plus className="h-3.5 w-3.5" />
                {t('pdf.appendPageBtn')}
              </button>
              {totalPages > 1 &&
                (confirmDeletePage ? (
                  <span className="inline-flex items-center gap-1 rounded-xl bg-[var(--sem-danger-bg)] px-2 py-1 text-[11px] text-[var(--sem-danger-fg)]">
                    删第{pageNumber}页？
                    <button
                      type="button"
                      onClick={() => void handleDeleteCurrentNotebookPage()}
                      className="rounded bg-[var(--sem-danger-fg)] px-1.5 py-0.5 text-[var(--surface-base)]"
                    >
                      {t('common.confirm')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeletePage(false)}
                      className="rounded border border-[var(--sem-danger-fg)]/25 bg-[var(--surface-container)] px-1.5 py-0.5"
                    >
                      {t('common.cancel')}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmDeletePage(true)}
                    className="inline-flex items-center gap-1 rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--surface-container)] px-2 py-1.5 text-[var(--sem-danger-fg)] hover:bg-[var(--sem-danger-bg)]"
                    title="删除当前空白页（会同步删除该页批注）"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    {t('pdf.deletePageBtn')}
                  </button>
                ))}
            </div>
          )}
          <div className="inline-flex items-center gap-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-1.5 py-1">
            <button
              type="button"
              disabled={pageNumber <= 1}
              onClick={() => viewport.jump(Math.max(1, pageNumber - 1))}
              className="rounded-lg p-1 hover:bg-[var(--surface-hover)] disabled:opacity-35"
              aria-label={t('pdf.prevPage')}
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            {isPdf ? (
              <label className="inline-flex items-center gap-1 font-medium tabular-nums">
                <input type="number" min={1} max={totalPages} key={pageNumber}
                  defaultValue={pageNumber} aria-label={t('pdf.quickJump')}
                  className="w-14 rounded-lg bg-[var(--surface-container)] py-1 text-center"
                  onKeyDown={event => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                    if (event.key === 'Escape') {
                      event.currentTarget.value = String(pageNumber);
                      event.currentTarget.blur();
                    }
                  }}
                  onBlur={event => {
                    const next = Math.trunc(event.currentTarget.valueAsNumber);
                    if (Number.isFinite(next) && next !== pageNumber) {
                      viewport.jump(Math.min(totalPages, Math.max(1, next)));
                    }
                    event.currentTarget.value = String(pageNumber);
                  }} />
                <span className="pr-1 text-[var(--text-secondary)]">/ {totalPages}</span>
              </label>
            ) : (
              <select
                value={pageNumber}
                onChange={(e) => setPageNumber(Number(e.target.value))}
                className="max-w-[160px] rounded-lg bg-transparent px-1 py-0.5 text-center font-medium text-[var(--text-primary)] focus:outline-none"
                aria-label="切换页面或工作表"
              >
                {sectionLabels.map((lbl, idx) => (
                  <option key={`${lbl}-${idx}`} value={idx + 1}>
                    {idx + 1}/{totalPages} · {lbl}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              disabled={pageNumber >= totalPages}
              onClick={() => viewport.jump(Math.min(totalPages, pageNumber + 1))}
              className="rounded-lg p-1 hover:bg-[var(--surface-hover)] disabled:opacity-35"
              aria-label={t('pdf.nextPage')}
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {(() => {
            const isMac = isMacPlatform();
            const zoomOutKey = formatShortcutCombo(['Mod', '-'], isMac);
            const zoomFitKey = formatShortcutCombo(['Mod', '0'], isMac);
            const zoomInKey = formatShortcutCombo(['Mod', '='], isMac);
            return (
              <div className="inline-flex items-center gap-1 rounded-xl border border-[var(--divider)] bg-[var(--surface-hover)] px-1.5 py-1">
                <button
                  type="button"
                  onClick={() => zoomAroundViewportCenter(scale - 0.15)}
                  className="rounded-lg p-1 hover:bg-[var(--surface-hover)]"
                  title={`缩小 (${zoomOutKey})`}
                  aria-label="缩小"
                >
                  <ZoomOut className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => fitWidth()}
                  title={`${t('shortcuts.fitWidth')} (${zoomFitKey})`}
                  className="min-w-[44px] rounded-lg px-1 py-0.5 text-center font-medium hover:bg-[var(--surface-hover-strong)]"
                >
                  {Math.round(scale * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => zoomAroundViewportCenter(scale + 0.15)}
                  className="rounded-lg p-1 hover:bg-[var(--surface-hover)]"
                  title={`放大 (${zoomInKey})`}
                  aria-label="放大"
                >
                  <ZoomIn className="h-4 w-4" />
                </button>
              </div>
            );
          })()}
        </div>
      </div>

      {/* 隐藏的图片插入选择器 */}
      <input
        ref={insertImgInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleInsertImage(f);
          e.target.value = '';
        }}
      />

      {/* 主批注工具栏 */}
      <PdfToolbar
        tool={effectiveTool}
        onToolChange={(next) => {
          setTool(next);
          if (next !== 'lasso') setSelectedStrokeIds([]);
        }}
        brush={brush}
        onBrushChange={handleBrushChange}
        lineStyle={lineStyle}
        onLineStyleChange={setLineStyle}
        color={color}
        onColorChange={handleActiveColorChange}
        savedColors={savedColors}
        onSavedColorsChange={handleSavedColorsChange}
        size={size}
        onSizeChange={setSize}
        smoothing={smoothing}
        onSmoothingChange={setSmoothing}
        pressureSensitivity={pressureSensitivity}
        onPressureSensitivityChange={handlePressureSensitivityChange}
        stylusBarrelAction={stylusBarrelAction}
        onStylusBarrelActionChange={handleStylusBarrelActionChange}
        onOpenShortcutHelp={() => setShortcutHelpOpen(true)}
        autoShapeEnabled={autoShapeEnabled}
        onToggleAutoShape={setAutoShapeEnabled}
        eraserKind={eraserKind}
        onEraserKindChange={setEraserKind}
        eraserSize={eraserSize}
        onEraserSizeChange={setEraserSize}
        eraserMode={eraserMode}
        onEraserModeChange={setEraserMode}
        stylusOnlyMode={stylusOnlyMode}
        onToggleStylusOnly={handleToggleStylusOnlyManual}
        softPaperDim={softPaperDim}
        onToggleSoftPaperDim={() => setSoftPaperDim((v) => !v)}
        betaDiagnosticsEnabled={betaDiagnosticsEnabled}
        onToggleBetaDiagnostics={handleToggleBetaDiagnostics}
        marginExpanded={activeDoc.marginExpansionEnabled}
        onToggleMarginExpanded={(v) => void updateActiveDoc({ marginExpansionEnabled: v })}
        scratchpadOpen={scratchpadOpen}
        onToggleScratchpad={() => setScratchpadOpen((v) => !v)}
        activeLayer={activeDoc.activeLayer}
        onActiveLayerChange={(layer: AnnotationLayerId) =>
          void updateActiveDoc({ activeLayer: layer })
        }
        layerVisibility={activeDoc.layerVisibility}
        onToggleLayerVisibility={(key: keyof LayerVisibility) =>
          void updateActiveDoc({
            layerVisibility: {
              ...activeDoc.layerVisibility,
              [key]: !activeDoc.layerVisibility[key],
            },
          })
        }
        canUndo={undoStack.length > 0}
        canRedo={redoStack.length > 0}
        onUndo={handleUndo}
        onRedo={handleRedo}
        onTapeAction={handleTapeAction}
        onTriggerInsertImage={() => insertImgInputRef.current?.click()}
        onOpenPackManager={() => setPackModalOpen(true)}
        onExportPdf={() => void handleExportPdf()}
        onExportPngSnapshot={() => void handleExportPngSnapshot()}
        isExporting={isExporting}
        isPdf={isPdf}
        isExperimental={activeDoc.isExperimental}
      />

      {activeDoc.notebookTemplate === 'cornell' && !activeDoc.notebookTemplateIsImage && (
        <div className="folio-secondary rounded-xl border border-[var(--divider-subtle)] bg-[var(--accent-container)]/45 px-3.5 py-1.5 text-[11px] text-[var(--accent-on-container)]">
          康奈尔笔记分区引导：<strong>顶部淡青区</strong>写课题与日期 · <strong>左侧淡米栏</strong>写关键词/提问线索 · <strong>右侧白底横线区</strong>记课堂主体 · <strong>底部淡暖区</strong>写一句话总结。
        </div>
      )}

      {toastMsg && (
        <div className="rounded-xl border border-[var(--accent-primary)]/25 bg-[var(--accent-container)] px-4 py-2 text-xs font-medium text-[var(--accent-on-container)]">
          {toastMsg}
        </div>
      )}

      {renderError && (
        <div role="alert" className="rounded-xl border border-[var(--sem-danger-fg)]/25 bg-[var(--sem-danger-bg)] px-4 py-3 text-xs leading-relaxed text-[var(--sem-danger-fg)]">
          {renderError}
          {isPdf && !book && !isDocLoading && (
            <button type="button" className="ml-2 rounded-lg px-2 py-1 font-semibold underline"
              onClick={() => setOpenAttempt(n => n + 1)}>{t('pdf.reopen')}</button>
          )}
        </div>
      )}

      {capState.shouldPromptSwitch && !capState.dismissedForSession && stylusOnlyMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--sem-warn-fg)]/25 bg-[var(--sem-warn-bg)] px-3.5 py-2.5 text-xs text-[var(--sem-warn-fg)]">
          <span className="inline-flex items-center gap-1.5">
            <Hand className="h-4 w-4 shrink-0" />
            未检测到触控笔信号；如果你用的是第三方电容笔，请切换到「手指/鼠标均可写」模式。
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                handleToggleStylusOnlyManual(false);
                setCapState((prev) => ({
                  ...prev,
                  shortTouchCount: 0,
                  shouldPromptSwitch: false,
                }));
              }}
              className="rounded-lg bg-[var(--accent-primary)] px-2.5 py-1 text-[11px] font-medium text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
            >
              一键切换为触控均可写
            </button>
            <button
              type="button"
              onClick={() =>
                setCapState((prev) => ({
                  ...prev,
                  dismissedForSession: true,
                  shouldPromptSwitch: false,
                }))
              }
              className="rounded-lg p-1 text-[var(--sem-warn-fg)] hover:bg-[var(--sem-warn-bg)]"
              aria-label="本次会话不再提示"
              title="本次会话不再提示"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {isMissingOriginalBlob ? (
        <div className="flex min-h-[55dvh] flex-col items-center justify-center rounded-2xl border border-[var(--sem-warn-fg)]/25 bg-[var(--surface-container)] p-8 text-center shadow-xs">
          <FileUp className="h-12 w-12 text-[var(--sem-warn-fg)]" />
          <h2 className="mt-3 text-base font-semibold text-[var(--text-primary)]">
            该文档仅同步了笔记与批注，原文件未同步
          </h2>
          <p className="mt-2 max-w-md text-xs leading-relaxed text-[var(--text-secondary)]">
            你在另一台设备上传或导出备份时未勾选「打包原文档文件」。文档《{activeDoc.title}》原有的 {activeDoc.pageCount} 页元信息与手写批注都已完整保存在本机，只需重新选择同一份本地原文件，所有批注立刻归位。
          </p>
          <input
            ref={relinkFileInputRef}
            type="file"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleRelinkOriginalFile(f);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            onClick={() => relinkFileInputRef.current?.click()}
            className="mt-5 inline-flex items-center gap-1.5 rounded-xl bg-[var(--accent-primary)] px-5 py-2.5 text-xs font-semibold text-[var(--accent-on-primary)] hover:bg-[var(--accent-hover)]"
          >
            <FileUp className="h-4 w-4" />
            重新选择本地原文件关联
          </button>
        </div>
      ) : isDocLoading || (isPdf && !book && !renderError) ? (
        <div role="status" className="flex min-h-56 flex-1 flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--divider)] bg-[var(--surface-container)] text-sm text-[var(--text-secondary)]">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--accent-primary)]" />
          {t('pdf.opening')}
          <progress aria-label={t('pdf.opening')} className="h-1 w-40 accent-[var(--accent-primary)]" />
        </div>
      ) : (
        <div className={isPdf ? 'pdf-reader-split relative flex min-h-56 flex-1 gap-3' :
          `flex min-h-[68dvh] gap-4 ${totalPages > 1 ? 'mb-14' : ''}`}>
          {isPdf && book ? (
            <PdfContinuousReader
              book={book} documentRecord={activeDoc} active={isActive}
              scroller={scrollContainerRef} viewport={viewport} page={pageNumber}
              scale={scale} dim={softPaperDim} marginRatio={marginRatio}
              showThumbnails={showThumbnails} onCloseThumbnails={() => setShowThumbnails(false)}
              onFocusPage={setPageNumber} renderStage={renderStage}
            />
          ) : !isPdf && (
            <DocumentScroller scroller={scrollContainerRef}>
              {renderStage(pageNumber, baseSize)}
            </DocumentScroller>
          )}

          <PageScratchpadDrawer
            open={scratchpadOpen}
            isActive={isActive}
            docUuid={activeDoc.uuid}
            pageNumber={pageNumber}
            stylusOnlyMode={stylusOnlyMode}
            onClose={() => setScratchpadOpen(false)}
          />
        </div>
      )}

      {betaDiagnosticsEnabled && <PenDiagnosticsBadge snapshot={diagSnapshot} />}

      {/* 笔身键/双击秒切橡皮或自动防误触 1 秒轻胶囊提示 */}
      {stylusPillMsg && (
        <div
          role="status"
          data-testid="stylus-toggle-pill"
          className="pointer-events-none fixed top-4 left-1/2 z-50 -translate-x-1/2 rounded-full bg-[#1E1F20]/90 px-4 py-1.5 text-xs font-medium text-white shadow-lg backdrop-blur-xs"
          style={{ marginTop: 'var(--safe-top, 0px)' }}
        >
          {stylusPillMsg}
        </div>
      )}

      {/* 底部轻量悬浮快捷翻页胶囊（多页文档不用切模式也能直接切页/跳页） */}
      <FloatingPageNavigator
        pageNumber={pageNumber}
        totalPages={totalPages}
        currentLabel={currentSectionLabel}
        onPageChange={viewport.jump}
      />

      {/* 套索一键换笔触浮动操作条 */}
      <LassoQuickBar
        selectedCount={selectedStrokeIds.length}
        currentColor={color}
        savedColors={savedColors}
        onSavedColorsChange={handleSavedColorsChange}
        onChangeBrush={(b) =>
          commitSnapshot({
            strokes: restyleSelectedStrokes(strokes, selectedStrokeIds, { brush: b }),
            tapes,
            elements,
          })
        }
        onChangeColor={(c) =>
          commitSnapshot({
            strokes: restyleSelectedStrokes(strokes, selectedStrokeIds, { color: c }),
            tapes,
            elements,
          })
        }
        onChangeLineStyle={(ls) =>
          commitSnapshot({
            strokes: restyleSelectedStrokes(strokes, selectedStrokeIds, { lineStyle: ls }),
            tapes,
            elements,
          })
        }
        onScaleSize={(factor) => {
          const next = strokes.map((s) =>
            selectedStrokeIds.includes(s.id)
              ? { ...s, size: Math.max(1, Math.min(36, Number((s.size * factor).toFixed(1)))) }
              : s,
          );
          commitSnapshot({ strokes: next, tapes, elements });
        }}
        onDelete={() => {
          const idSet = new Set(selectedStrokeIds);
          commitSnapshot({
            strokes: strokes.filter((s) => !idSet.has(s.id)),
            tapes,
            elements,
          });
          setSelectedStrokeIds([]);
        }}
        onClearSelection={() => setSelectedStrokeIds([])}
      />

      {/* 键盘快捷键速查弹窗 */}
      <ShortcutHelpModal
        open={shortcutHelpOpen}
        onClose={() => setShortcutHelpOpen(false)}
      />

      {packModalOpen && (
        <Suspense fallback={null}>
          <LazyPackManagerModal
            open={packModalOpen}
            initialFilter="elements"
            pickerMode="elements"
            onPickAsset={(asset) => void handleInsertPackSticker(asset)}
            onClose={() => setPackModalOpen(false)}
          />
        </Suspense>
      )}

      {/* AI 框选解读弹窗 */}
      <AiCropModal
        cropRect={cropRect}
        baseCanvas={isPdf ? baseCanvasRef.current : null}
        baseDomElement={!isPdf ? baseDomRef.current : null}
        baseWidth={baseSize.width}
        baseHeight={baseSize.height}
        strokes={strokes}
        tapes={tapes}
        elements={elements}
        layerVisibility={activeDoc.layerVisibility}
        docUuid={activeDoc.uuid}
        docTitle={activeDoc.title}
        pageNumber={pageNumber}
        sectionLabel={currentSectionLabel}
        visionConfig={visionConfig}
        activeSolveSlot={activeSolveSlot}
        onClose={() => setCropRect(null)}
        onAiError={onAiError}
        onUsageUpdated={onUsageUpdated}
      />
    </div>
  );
}
