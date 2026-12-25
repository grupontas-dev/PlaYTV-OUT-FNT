import React, { useState, useEffect, useMemo, useRef } from "react";
import {
  Folder,
  FolderPlus,
  Video,
  Trash2,
  Edit,
  Check,
  Minus,
  X,
  Loader2,
  Sparkles,
  Move,
  RefreshCw,
  Scissors,
  Search,
  Link as LinkIcon,
  ChevronRight,
  ChevronDown,
  FolderTree,
  LayoutGrid,
  List,
  Play,
  Copy,
  ArrowUp,
  Plus,
  Clock,
  Film,
  AlertTriangle,
  FileText,
  CheckCircle2,
  AlertCircle,
  Info,
  ListPlus,
  Tag,
  Subtitles,
  Activity,
  ShieldCheck,
  Volume2
} from "lucide-react";
import { PlayoutConfig, PythonMediaReport } from "../types.js";
import TmdbImporterModal from "./TmdbImporterModal.js";
import VideoBreaksEditor from "./VideoBreaksEditor.js";
import BatchBreakDetectorModal from "./BatchBreakDetectorModal.js";

interface FileExplorerProps {
  onRefresh?: () => void;
  onLinkSeries?: (folderPath: string, folderName: string) => void;
  config?: PlayoutConfig | null;
  initialFolder?: string;
}

interface ExplorerItem {
  id: string;
  name: string;
  path: string;
  relativePath: string;
  size?: number;
  isMedia?: boolean;
  ext?: string;
  duration?: number;
  durationNeedsAttention?: boolean;
  originalUrl?: string;
  type?: string;
  backdropUrl?: string;
  posterUrl?: string;
  description?: string;
  ratingTag?: string;
  tmdbRating?: number;
  breaks?: number[];
  introStart?: number;
  introEnd?: number;
  outroStart?: number;
  outroEnd?: number;
  createdAt?: number;
  originalFilename?: string;
  metadataJsonPath?: string;
}

interface SubfolderItem {
  name: string;
  path: string;
  relativePath: string;
  itemsCount: number;
  totalItemsCount: number;
  subfoldersCount: number;
  totalDuration: number;
}

interface TreeNode {
  name: string;
  path: string;
  itemsCount: number;
  totalItemsCount: number;
  totalDuration: number;
  children: TreeNode[];
}

interface ToastMessage {
  id: string;
  type: "success" | "error" | "info";
  message: string;
}

interface ConfirmDialogState {
  title: string;
  description: string;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
}

interface CheckboxControlProps {
  checked: boolean;
  indeterminate?: boolean;
  label: string;
  onToggle: (e: React.MouseEvent<HTMLButtonElement>) => void;
  className?: string;
}

function CheckboxControl({
  checked,
  indeterminate = false,
  label,
  onToggle,
  className = "",
}: CheckboxControlProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      aria-label={label}
      onClick={(e) => {
        e.stopPropagation();
        onToggle(e);
      }}
      onMouseDown={(e) => e.stopPropagation()}
      className={`w-5 h-5 rounded-md border flex items-center justify-center transition-colors cursor-pointer shrink-0 focus:outline-none focus:ring-2 focus:ring-indigo-400/60 ${
        checked
          ? "bg-indigo-600 border-indigo-400 text-white shadow-sm"
          : indeterminate
            ? "bg-indigo-600/25 border-indigo-400 text-indigo-200"
            : "bg-[#0D0F13]/90 border-slate-500/80 text-transparent hover:border-indigo-400 hover:bg-[#191D24]"
      } ${className}`}
    >
      {checked ? (
        <Check className="w-3.5 h-3.5 stroke-[2.75]" />
      ) : indeterminate ? (
        <Minus className="w-3.5 h-3.5 stroke-[2.75]" />
      ) : null}
    </button>
  );
}

export default function FileExplorer({ onRefresh, config, initialFolder }: FileExplorerProps) {
  // Navigation & current folder state
  const [currentPath, setCurrentPath] = useState<string>("/");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<{ name: string; path: string }[]>([
    { name: "Raiz (/)", path: "/" },
  ]);
  const [subfolders, setSubfolders] = useState<SubfolderItem[]>([]);
  const [files, setFiles] = useState<ExplorerItem[]>([]);
  const [totalMediaInFolder, setTotalMediaInFolder] = useState<number>(0);
  const [totalDurationInFolder, setTotalDurationInFolder] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Full folder tree hierarchy
  const [folderTree, setFolderTree] = useState<TreeNode | null>(null);
  const [expandedNodes, setExpandedNodes] = useState<Set<string>>(new Set(["/"]));

  // View Mode: default to Broadcast List view
  const [viewMode, setViewMode] = useState<"grid" | "list">(() => {
    const saved = localStorage.getItem("splx_explorer_view_mode");
    return saved === "grid" ? "grid" : "list";
  });

  // Filter & Search states
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [showPendingDurationOnly, setShowPendingDurationOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<string>("name-asc");

  // Selection states
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const lastSelectedFileIdRef = useRef<string | null>(null);
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);
  const [bulkCategoryValue, setBulkCategoryValue] = useState<string>("");

  // Notifications & Confirm dialog
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialogState | null>(null);

  // Modals & Action states
  const [showCreateModal, setShowCreateModal] = useState<boolean>(false);
  const [createParentPath, setCreateParentPath] = useState<string>("/");
  const [newFolderName, setNewFolderName] = useState<string>("");

  const [showMoveModal, setShowMoveModal] = useState<boolean>(false);
  const [movingTargets, setMovingTargets] = useState<{ path: string; name: string }[]>([]);
  const [selectedDestinationPath, setSelectedDestinationPath] = useState<string>("/");

  const [renamingItem, setRenamingItem] = useState<{ name: string; path: string } | null>(null);
  const [renameNewName, setRenameNewName] = useState<string>("");

  const [previewMedia, setPreviewMedia] = useState<ExplorerItem | null>(null);

  const [showManualModal, setShowManualModal] = useState<boolean>(false);
  const [manualTitle, setManualTitle] = useState<string>("");
  const [manualUrl, setManualUrl] = useState<string>("");
  const [manualType, setManualType] = useState<string>("Filme");
  const [manualDurationInput, setManualDurationInput] = useState<string>("10:00");
  const [manualError, setManualError] = useState<string | null>(null);
  const [addingManualLink, setAddingManualLink] = useState<boolean>(false);

  const [showTmdbModal, setShowTmdbModal] = useState<boolean>(false);
  const [showBatchBreaksModal, setShowBatchBreaksModal] = useState<boolean>(false);

  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [uploadingFile, setUploadingFile] = useState<boolean>(false);
  const [syncingDebrid, setSyncingDebrid] = useState<boolean>(false);
  const [pythonReports, setPythonReports] = useState<Record<string, PythonMediaReport>>({});
  const [analyzingIds, setAnalyzingIds] = useState<Record<string, boolean>>({});
  const [brokenThumbs, setBrokenThumbs] = useState<Record<string, boolean>>({});

  // Inline editing state for media metadata and breaks
  const [editingMedia, setEditingMedia] = useState<any | null>(null);
  const [isEditingBreaks, setIsEditingBreaks] = useState<boolean>(false);
  const [tmdbSearchResults, setTmdbSearchResults] = useState<any[]>([]);
  const [searchingTmdb, setSearchingTmdb] = useState<boolean>(false);
  const [editingMediaForm, setEditingMediaForm] = useState<{
    title: string;
    type: string;
    url: string;
    duration: number;
    backdropUrl: string;
    description: string;
    introStart: string;
    introEnd: string;
    outroStart: string;
    outroEnd: string;
    ratingTag: string;
    subtitleMode: "auto" | "burn_forced" | "burn_all" | "cc_only" | "off";
    subtitleUrl: string;
    subtitleCcUrl: string;
  }>({
    title: "",
    type: "Filme",
    url: "",
    duration: 0,
    backdropUrl: "",
    description: "",
    introStart: "",
    introEnd: "",
    outroStart: "",
    outroEnd: "",
    ratingTag: "",
    subtitleMode: "auto",
    subtitleUrl: "",
    subtitleCcUrl: "",
  });
  const [inspectingSubs, setInspectingSubs] = useState<boolean>(false);
  const [detectedSubTracks, setDetectedSubTracks] = useState<any[] | null>(null);
  const [recommendedBurnId, setRecommendedBurnId] = useState<string | null>(null);
  const [recommendedCcId, setRecommendedCcId] = useState<string | null>(null);

  const notify = (type: ToastMessage["type"], message: string) => {
    const id = `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-3), { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
  };

  useEffect(() => {
    localStorage.setItem("splx_explorer_view_mode", viewMode);
  }, [viewMode]);

  const fetchPythonReports = async () => {
    try {
      const res = await fetch("/api/python/reports");
      if (res.ok) {
        const data = await res.json();
        const reports: PythonMediaReport[] = Array.isArray(data.reports) ? data.reports : [];
        const map: Record<string, PythonMediaReport> = {};
        for (const r of reports) {
          if (r.cacheKey) map[r.cacheKey] = r;
        }
        setPythonReports(map);
      }
    } catch {
      // ignore if reports cache unavailable
    }
  };

  useEffect(() => {
    const saved = initialFolder || localStorage.getItem("splx_current_explorer_path") || "/";
    browseFolder(saved);
    fetchFolderTree();
    fetchPythonReports();
  }, []);

  useEffect(() => {
    if (initialFolder) {
      browseFolder(initialFolder);
    }
  }, [initialFolder]);

  const formatDuration = (secs?: number): string => {
    if (!secs || secs <= 0) return "00:00";
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    if (h > 0) {
      return `${h}h ${m.toString().padStart(2, "0")}m`;
    }
    return `${m}m ${s.toString().padStart(2, "0")}s`;
  };

  const formatShortDuration = (secs?: number): string => {
    if (!secs || secs <= 0) return "--:--";
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    if (h > 0) {
      return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
    }
    return `${m}:${s.toString().padStart(2, "0")}`;
  };

  const fetchFolderTree = async () => {
    try {
      const res = await fetch("/api/explorer/tree");
      if (res.ok) {
        const data = await res.json();
        if (data.tree) {
          setFolderTree(data.tree);
        }
      }
    } catch (e) {
      console.warn("Erro ao buscar árvore de pastas:", e);
    }
  };

  const browseFolder = async (folderPath: string) => {
    setLoading(true);
    setError(null);
    setSelectedPaths([]);
    lastSelectedFileIdRef.current = null;

    try {
      const res = await fetch("/api/explorer/browse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderPath }),
      });

      if (res.ok) {
        const data = await res.json();
        setCurrentPath(data.currentPath || "/");
        setParentPath(data.parentPath || null);
        setBreadcrumbs(data.breadcrumbs || [{ name: "Raiz (/)", path: "/" }]);
        setSubfolders(data.subfolders || []);
        setFiles(data.files || []);
        setTotalMediaInFolder(data.totalMediaInFolder || 0);
        setTotalDurationInFolder(data.totalDurationInFolder || 0);

        localStorage.setItem("splx_current_explorer_path", data.currentPath || "/");

        if (data.currentPath && data.currentPath !== "/") {
          const segs = data.currentPath.split("/").filter(Boolean);
          let acc = "";
          setExpandedNodes((prev) => {
            const next = new Set(prev);
            next.add("/");
            segs.forEach((s: string) => {
              acc += "/" + s;
              next.add(acc);
            });
            return next;
          });
        }
      } else {
        const err = await res.json().catch(() => ({ error: "Erro ao acessar pasta" }));
        setError(err.error || "Não foi possível carregar o conteúdo da pasta.");
      }
    } catch {
      setError("Falha de conexão com o servidor ao carregar a pasta.");
    } finally {
      setLoading(false);
      fetchFolderTree();
    }
  };

  const toggleNodeExpanded = (nodePath: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setExpandedNodes((prev) => {
      const next = new Set(prev);
      if (next.has(nodePath)) next.delete(nodePath);
      else next.add(nodePath);
      return next;
    });
  };

  const handleOpenCreateModal = (parent = currentPath) => {
    setCreateParentPath(parent);
    setNewFolderName("");
    setShowCreateModal(true);
  };

  const handleCreateFolderSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFolderName.trim()) return;

    setActionLoading(true);
    try {
      const res = await fetch("/api/explorer/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          parentPath: createParentPath,
          folderName: newFolderName.trim(),
        }),
      });

      if (res.ok) {
        const data = await res.json();
        setShowCreateModal(false);
        setNewFolderName("");
        notify("success", `Pasta "${newFolderName.trim()}" criada com sucesso.`);
        browseFolder(data.path || createParentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json().catch(() => ({ error: "Erro ao criar pasta." }));
        notify("error", err.error || "Erro ao criar pasta.");
      }
    } catch (err: any) {
      notify("error", "Erro ao conectar com o servidor: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleRenameSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!renamingItem || !renameNewName.trim()) return;

    setActionLoading(true);
    try {
      const res = await fetch("/api/explorer/rename", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          originalPath: renamingItem.path,
          newName: renameNewName.trim(),
        }),
      });

      if (res.ok) {
        setRenamingItem(null);
        setRenameNewName("");
        notify("success", "Item renomeado com sucesso.");
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json().catch(() => ({ error: "Erro ao renomear item." }));
        notify("error", err.error || "Erro ao renomear item.");
      }
    } catch (err: any) {
      notify("error", "Erro ao renomear: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const requestDeleteItem = (item: { name: string; path: string; isFolder?: boolean }) => {
    setConfirmDialog({
      title: item.isFolder ? "Excluir Pasta e Conteúdo" : "Excluir Mídia",
      description: item.isFolder
        ? `Tem certeza que deseja apagar a pasta "${item.name}" e todas as subpastas e mídias internas? Esta ação não pode ser desfeita.`
        : `Tem certeza que deseja remover a mídia "${item.name}" da biblioteca?`,
      confirmLabel: "Excluir",
      onConfirm: async () => {
        setActionLoading(true);
        try {
          const res = await fetch("/api/explorer/delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetPath: item.path }),
          });
          if (res.ok) {
            setSelectedPaths((prev) => prev.filter((p) => p !== item.path));
            notify("success", `"${item.name}" removido da biblioteca.`);
            browseFolder(currentPath);
            if (onRefresh) onRefresh();
          } else {
            const err = await res.json().catch(() => ({ error: "Erro ao apagar item." }));
            notify("error", err.error || "Erro ao apagar item.");
          }
        } catch (err: any) {
          notify("error", "Erro ao apagar: " + err.message);
        } finally {
          setActionLoading(false);
          setConfirmDialog(null);
        }
      },
    });
  };

  const handleAddFolderToPlaylist = async (targetFolderPath = currentPath, recursive = false) => {
    setActionLoading(true);
    try {
      const res = await fetch("/api/explorer/add-folder-to-playlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderPath: targetFolderPath, recursive }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        notify("success", data.message || `${data.addedCount} mídias adicionadas à grade.`);
        if (onRefresh) onRefresh();
      } else {
        notify("error", data.error || "Nenhuma mídia encontrada para adicionar à grade.");
      }
    } catch (e: any) {
      notify("error", "Erro ao adicionar pasta à grade: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleBulkAddToPlaylist = async (pathsToAdd = selectedPaths) => {
    if (pathsToAdd.length === 0) return;
    setActionLoading(true);
    try {
      const res = await fetch("/api/explorer/bulk-add-to-playlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetPaths: pathsToAdd }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        notify("success", data.message || `${data.addedCount} mídia(s) adicionada(s) à grade!`);
        if (onRefresh) onRefresh();
      } else {
        notify("error", data.error || "Não foi possível adicionar a seleção à grade.");
      }
    } catch (e: any) {
      notify("error", "Erro ao adicionar à grade: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleOpenMoveModal = (items: { path: string; name: string }[]) => {
    if (items.length === 0) return;
    setMovingTargets(items);
    setSelectedDestinationPath(currentPath === "/" ? "/" : parentPath || "/");
    setShowMoveModal(true);
  };

  const handleExecuteMove = async () => {
    if (movingTargets.length === 0 || !selectedDestinationPath) return;

    setActionLoading(true);
    try {
      const res = await fetch("/api/explorer/bulk-move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourcePaths: movingTargets.map((t) => t.path),
          targetDir: selectedDestinationPath,
        }),
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setShowMoveModal(false);
        setSelectedPaths([]);
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
        if (data.errors && data.errors.length > 0) {
          notify("info", data.errors.join(" • "));
        } else {
          notify("success", `${movingTargets.length} item(ns) movido(s) para "${selectedDestinationPath}".`);
        }
      } else {
        notify("error", data.error || "Erro ao mover itens.");
      }
    } catch (err: any) {
      notify("error", "Erro ao mover: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleDropOnFolder = async (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPath(null);

    try {
      const dataStr = e.dataTransfer.getData("application/json");
      if (!dataStr) return;
      const dragItem = JSON.parse(dataStr);
      if (!dragItem || !dragItem.path || dragItem.path === targetDir) return;

      const sourcePaths = selectedPaths.includes(dragItem.path) ? selectedPaths : [dragItem.path];

      setActionLoading(true);
      const res = await fetch("/api/explorer/bulk-move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourcePaths, targetDir }),
      });

      if (res.ok) {
        setSelectedPaths([]);
        notify("success", `${sourcePaths.length} item(ns) movido(s) para "${targetDir}".`);
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json().catch(() => ({ error: "Erro ao mover item." }));
        notify("error", err.error || "Erro ao mover item arrastado.");
      }
    } catch (err: any) {
      console.error(err);
    } finally {
      setActionLoading(false);
    }
  };

  const filteredSubfolders = useMemo(() => {
    return subfolders
      .filter((f) => f.name.toLowerCase().includes(searchTerm.toLowerCase()))
      .sort((a, b) => {
        if (sortBy === "name-desc") return b.name.localeCompare(a.name, undefined, { numeric: true });
        if (sortBy === "count-desc") return b.totalItemsCount - a.totalItemsCount;
        if (sortBy === "duration-desc") return b.totalDuration - a.totalDuration;
        return a.name.localeCompare(b.name, undefined, { numeric: true });
      });
  }, [subfolders, searchTerm, sortBy]);

  const filteredFiles = useMemo(() => {
    let list = files;

    if (showPendingDurationOnly) {
      list = list.filter((f) => f.durationNeedsAttention);
    }

    if (selectedCategory !== "ALL") {
      list = list.filter((f) => f.type === selectedCategory);
    }

    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      list = list.filter(
        (f) =>
          f.name.toLowerCase().includes(q) ||
          (f.originalFilename && f.originalFilename.toLowerCase().includes(q))
      );
    }

    return [...list].sort((a, b) => {
      if (sortBy === "name-desc") return b.name.localeCompare(a.name, undefined, { numeric: true });
      if (sortBy === "duration-desc") return (b.duration || 0) - (a.duration || 0);
      if (sortBy === "duration-asc") return (a.duration || 0) - (b.duration || 0);
      if (sortBy === "date-desc") return (b.createdAt || 0) - (a.createdAt || 0);
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  }, [files, showPendingDurationOnly, selectedCategory, searchTerm, sortBy]);

  // Selection handlers with Shift+Click range support
  const handleToggleSelect = (
    targetId: string,
    event?: React.MouseEvent,
    isMediaFile = false
  ) => {
    if (isMediaFile && event?.shiftKey && lastSelectedFileIdRef.current) {
      const visibleIds = filteredFiles.map((f) => f.id);
      const anchorIdx = visibleIds.indexOf(lastSelectedFileIdRef.current);
      const currentIdx = visibleIds.indexOf(targetId);
      if (anchorIdx !== -1 && currentIdx !== -1) {
        const [start, end] = anchorIdx < currentIdx ? [anchorIdx, currentIdx] : [currentIdx, anchorIdx];
        const rangeIds = visibleIds.slice(start, end + 1);
        setSelectedPaths((prev) => Array.from(new Set([...prev, ...rangeIds])));
        lastSelectedFileIdRef.current = targetId;
        return;
      }
    }

    setSelectedPaths((prev) => {
      const exists = prev.includes(targetId);
      return exists ? prev.filter((p) => p !== targetId) : [...prev, targetId];
    });
    if (isMediaFile) {
      lastSelectedFileIdRef.current = targetId;
    }
  };

  const handleToggleSelectAllFiles = () => {
    const fileIds = filteredFiles.map((f) => f.id);
    if (fileIds.length === 0) return;
    const allFilesSelected = fileIds.every((id) => selectedPaths.includes(id));
    if (allFilesSelected) {
      setSelectedPaths((prev) => prev.filter((p) => !fileIds.includes(p)));
    } else {
      setSelectedPaths((prev) => Array.from(new Set([...prev, ...fileIds])));
    }
  };

  const handleToggleSelectAllSubfolders = () => {
    const folderIds = filteredSubfolders.map((f) => f.path);
    if (folderIds.length === 0) return;
    const allFoldersSelected = folderIds.every((p) => selectedPaths.includes(p));
    if (allFoldersSelected) {
      setSelectedPaths((prev) => prev.filter((p) => !folderIds.includes(p)));
    } else {
      setSelectedPaths((prev) => Array.from(new Set([...prev, ...folderIds])));
    }
  };

  const selectedFolderCount = useMemo(
    () => selectedPaths.filter((p) => p.startsWith("/")).length,
    [selectedPaths]
  );
  const selectedFileCount = useMemo(
    () => selectedPaths.filter((p) => !p.startsWith("/")).length,
    [selectedPaths]
  );

  const visibleFileIds = useMemo(() => filteredFiles.map((f) => f.id), [filteredFiles]);
  const selectedVisibleFilesCount = useMemo(
    () => visibleFileIds.filter((id) => selectedPaths.includes(id)).length,
    [visibleFileIds, selectedPaths]
  );
  const allFilesSelected =
    visibleFileIds.length > 0 && selectedVisibleFilesCount === visibleFileIds.length;
  const someFilesSelected =
    selectedVisibleFilesCount > 0 && selectedVisibleFilesCount < visibleFileIds.length;

  const visibleFolderPaths = useMemo(
    () => filteredSubfolders.map((f) => f.path),
    [filteredSubfolders]
  );
  const selectedVisibleFoldersCount = useMemo(
    () => visibleFolderPaths.filter((p) => selectedPaths.includes(p)).length,
    [visibleFolderPaths, selectedPaths]
  );
  const allFoldersSelected =
    visibleFolderPaths.length > 0 && selectedVisibleFoldersCount === visibleFolderPaths.length;

  // Bulk operations
  const requestBulkDelete = () => {
    if (selectedPaths.length === 0) return;
    const count = selectedPaths.length;
    setConfirmDialog({
      title: `Excluir ${count} item(ns) selecionado(s)`,
      description: `Esta ação apagará permanentemente ${count} item(ns) selecionado(s) da biblioteca (incluindo mídias internas de pastas selecionadas).`,
      confirmLabel: `Excluir (${count})`,
      onConfirm: async () => {
        setActionLoading(true);
        try {
          const res = await fetch("/api/explorer/bulk-delete", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ targetPaths: selectedPaths }),
          });
          if (res.ok) {
            setSelectedPaths([]);
            notify("success", `${count} item(ns) excluído(s).`);
            browseFolder(currentPath);
            if (onRefresh) onRefresh();
          } else {
            const err = await res.json().catch(() => ({ error: "Erro ao excluir itens." }));
            notify("error", err.error || "Erro ao excluir itens em lote.");
          }
        } catch (e: any) {
          notify("error", "Erro ao excluir em lote: " + e.message);
        } finally {
          setActionLoading(false);
          setConfirmDialog(null);
        }
      },
    });
  };

  const handleBulkChangeCategory = async (newType: string) => {
    if (!newType) return;
    const fileIds = selectedPaths.filter((p) => !p.startsWith("/"));
    if (fileIds.length === 0) {
      notify("info", "Selecione pelo menos um arquivo de mídia para alterar a categoria.");
      setBulkCategoryValue("");
      return;
    }

    setActionLoading(true);
    try {
      const res = await fetch("/api/contents/bulk-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: fileIds, updates: { type: newType } }),
      });

      if (res.ok) {
        notify("success", `Categoria alterada para "${newType}" em ${fileIds.length} mídia(s).`);
        setBulkCategoryValue("");
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json().catch(() => ({ error: "Erro ao alterar categoria." }));
        notify("error", err.error || "Erro ao alterar categoria.");
      }
    } catch (e: any) {
      notify("error", "Erro de conexão: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleBulkDetectDuration = async () => {
    const fileIds = selectedPaths.filter((p) => !p.startsWith("/"));
    const targets = fileIds.length > 0 ? fileIds : files.map((f) => f.id);

    if (targets.length === 0) {
      notify("info", "Nenhum arquivo de vídeo disponível para sondar.");
      return;
    }

    setActionLoading(true);
    let updatedCount = 0;
    try {
      for (const id of targets) {
        const res = await fetch("/api/contents/bulk-detect-duration", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: [id] }),
        });
        if (res.ok) {
          const result = await res.json();
          updatedCount += result.updatedCount || 0;
        }
      }
      notify("success", `Duração verificada para ${updatedCount} de ${targets.length} mídia(s).`);
      browseFolder(currentPath);
      if (onRefresh) onRefresh();
    } catch (e: any) {
      notify("error", "Erro ao sondar duração: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleAnalyzePython = async (contentId: string, force = false) => {
    setAnalyzingIds((prev) => ({ ...prev, [contentId]: true }));
    try {
      const res = await fetch("/api/python/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentId, force }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && !json.error) {
        const report = (json.report || json) as PythonMediaReport;
        setPythonReports((prev) => ({ ...prev, [contentId]: report }));
        notify(
          "success",
          `Análise Python concluída (${
            report.integratedLufs !== null && report.integratedLufs !== undefined
              ? `${report.integratedLufs} LUFS`
              : report.integrityStatus || "OK"
          }).`
        );
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        notify("error", json.error || "Falha na análise Python da mídia.");
      }
    } catch (e: any) {
      notify("error", "Erro ao executar análise Python: " + e.message);
    } finally {
      setAnalyzingIds((prev) => {
        const next = { ...prev };
        delete next[contentId];
        return next;
      });
    }
  };

  const handleBulkAnalyzePython = async () => {
    const fileIds = selectedPaths.filter((p) => !p.startsWith("/"));
    const targets = fileIds.length > 0 ? fileIds : filteredFiles.slice(0, 10).map((f) => f.id);
    if (targets.length === 0) return;

    setActionLoading(true);
    let okCount = 0;
    try {
      for (const id of targets) {
        setAnalyzingIds((prev) => ({ ...prev, [id]: true }));
        const res = await fetch("/api/python/analyze", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ contentId: id, force: false }),
        });
        const json = await res.json().catch(() => ({}));
        if (res.ok && !json.error) {
          okCount += 1;
          const report = (json.report || json) as PythonMediaReport;
          setPythonReports((prev) => ({ ...prev, [id]: report }));
        }
        setAnalyzingIds((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
      notify("success", `Análise Python (EBU R128 + Integridade) concluída em ${okCount}/${targets.length} mídia(s).`);
      browseFolder(currentPath);
      if (onRefresh) onRefresh();
    } catch (e: any) {
      notify("error", "Erro na análise em lote Python: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSyncDebrid = async () => {
    setSyncingDebrid(true);
    setActionLoading(true);
    try {
      const configuredUrl = config?.debridSyncUrl?.trim();
      const res = await fetch("/api/real-debrid/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(configuredUrl ? { url: configuredUrl } : {}),
      });
      const data = await res.json();
      if (res.ok) {
        notify("success", "Sincronização com o Real-Debrid concluída.");
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        notify("error", data.error || "Erro na sincronização Real-Debrid.");
      }
    } catch (err: any) {
      notify("error", "Erro ao conectar: " + err.message);
    } finally {
      setSyncingDebrid(false);
      setActionLoading(false);
    }
  };

  const handleAddManualLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) {
      setManualError("O título é obrigatório.");
      return;
    }
    if (!manualUrl.trim()) {
      setManualError("A URL ou caminho do vídeo é obrigatória.");
      return;
    }

    let seconds = 0;
    const cleanDuration = manualDurationInput.trim();
    if (cleanDuration.includes(":")) {
      const parts = cleanDuration.split(":");
      if (parts.length === 2) {
        const m = parseInt(parts[0], 10);
        const s = parseInt(parts[1], 10);
        if (!isNaN(m) && !isNaN(s)) seconds = m * 60 + s;
      } else if (parts.length === 3) {
        const h = parseInt(parts[0], 10);
        const m = parseInt(parts[1], 10);
        const s = parseInt(parts[2], 10);
        if (!isNaN(h) && !isNaN(m) && !isNaN(s)) seconds = h * 3600 + m * 60 + s;
      }
    } else {
      const parsedSecs = parseInt(cleanDuration, 10);
      if (!isNaN(parsedSecs)) seconds = parsedSecs;
    }

    if (seconds <= 0) {
      setManualError("Insira uma duração válida em MM:SS ou segundos (ex: 10:00 ou 600).");
      return;
    }

    setAddingManualLink(true);
    setManualError(null);

    try {
      const res = await fetch("/api/contents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: manualTitle.trim(),
          type: manualType,
          url: manualUrl.trim(),
          duration: seconds,
          folderPath: currentPath || "/",
        }),
      });

      if (res.ok) {
        setShowManualModal(false);
        setManualTitle("");
        setManualUrl("");
        setManualType("Filme");
        setManualDurationInput("10:00");
        notify("success", "Mídia vinculada à pasta atual.");
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json().catch(() => ({ error: "Erro ao registrar link" }));
        setManualError(err.error || "Não foi possível registrar o link.");
      }
    } catch (err: any) {
      setManualError("Erro ao conectar com o servidor: " + err.message);
    } finally {
      setAddingManualLink(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingFile(true);
    const formData = new FormData();
    formData.append("mediaFile", file);

    try {
      const res = await fetch("/api/media/upload", {
        method: "POST",
        body: formData,
      });

      if (res.ok) {
        const data = await res.json();
        const displayTitle = file.name.split(".").slice(0, -1).join(".") || file.name;

        const cRes = await fetch("/api/contents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: displayTitle,
            type: "Filme",
            url: data.url,
            duration: 1800,
            folderPath: currentPath || "/",
          }),
        });

        if (cRes.ok) {
          notify("success", `"${displayTitle}" enviado para ${currentPath}.`);
          browseFolder(currentPath);
          if (onRefresh) onRefresh();
        } else {
          notify("error", "Falha ao registrar mídia na biblioteca.");
        }
      } else {
        notify("error", "Erro no upload do arquivo.");
      }
    } catch (err: any) {
      notify("error", "Erro de conexão no upload: " + err.message);
    } finally {
      setUploadingFile(false);
      e.target.value = "";
    }
  };

  const handleStartEditMedia = async (item: ExplorerItem) => {
    setActionLoading(true);
    try {
      const res = await fetch("/api/contents");
      const contents = await res.json();
      const content = contents.find((c: any) => c.id === item.id || c.id === item.path);

      if (content) {
        setEditingMedia(content);
        setDetectedSubTracks(null);
        setRecommendedBurnId(null);
        setRecommendedCcId(null);
        setEditingMediaForm({
          title: content.title || "",
          type: content.type || "Filme",
          url: content.url || "",
          duration: content.duration || 0,
          backdropUrl: content.backdropUrl || "",
          description: content.description || "",
          introStart: content.introStart !== undefined && content.introStart !== null ? String(content.introStart) : "",
          introEnd: content.introEnd !== undefined && content.introEnd !== null ? String(content.introEnd) : "",
          outroStart: content.outroStart !== undefined && content.outroStart !== null ? String(content.outroStart) : "",
          outroEnd: content.outroEnd !== undefined && content.outroEnd !== null ? String(content.outroEnd) : "",
          ratingTag: content.ratingTag || "",
          subtitleMode: content.subtitleMode || "auto",
          subtitleUrl: content.subtitleUrl || "",
          subtitleCcUrl: content.subtitleCcUrl || "",
        });
        setIsEditingBreaks(false);
        setTimeout(() => {
          document.getElementById("editing-media-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 120);
      } else {
        notify("error", "Não foi possível encontrar este arquivo na base de mídias.");
      }
    } catch (err: any) {
      notify("error", "Erro ao buscar detalhes da mídia: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleInspectMediaSubtitles = async () => {
    if (!editingMediaForm.url.trim()) return;
    setInspectingSubs(true);
    try {
      const res = await fetch("/api/live/subtitles/inspect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contentId: editingMedia?.id,
          url: editingMediaForm.url.trim(),
        }),
      });
      const data = await res.json();
      if (res.ok && data.success) {
        setDetectedSubTracks(Array.isArray(data.tracks) ? data.tracks : []);
        setRecommendedBurnId(data.recommendedBurnId || null);
        setRecommendedCcId(data.recommendedCcId || null);
      } else {
        notify("error", data.error || "Falha ao detectar legendas do vídeo.");
      }
    } catch (err: any) {
      notify("error", "Erro ao sondar legendas: " + err.message);
    } finally {
      setInspectingSubs(false);
    }
  };

  const handleSaveMediaDetails = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingMedia) return;

    setActionLoading(true);
    try {
      const payload: any = {
        title: editingMediaForm.title,
        type: editingMediaForm.type,
        url: editingMediaForm.url,
        duration: Number(editingMediaForm.duration) || 0,
        backdropUrl: editingMediaForm.backdropUrl,
        description: editingMediaForm.description,
        introStart: editingMediaForm.introStart !== "" ? Number(editingMediaForm.introStart) : null,
        introEnd: editingMediaForm.introEnd !== "" ? Number(editingMediaForm.introEnd) : null,
        outroStart: editingMediaForm.outroStart !== "" ? Number(editingMediaForm.outroStart) : null,
        outroEnd: editingMediaForm.outroEnd !== "" ? Number(editingMediaForm.outroEnd) : null,
        ratingTag: editingMediaForm.ratingTag,
        subtitleMode: editingMediaForm.subtitleMode,
        subtitleUrl: editingMediaForm.subtitleUrl.trim(),
        subtitleCcUrl: editingMediaForm.subtitleCcUrl.trim(),
      };

      const res = await fetch(`/api/contents/${editingMedia.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (res.ok) {
        setEditingMedia(null);
        notify("success", "Propriedades da mídia salvas.");
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json().catch(() => ({ error: "Erro ao salvar alterações." }));
        notify("error", err.error || "Erro ao salvar alterações na mídia.");
      }
    } catch (err: any) {
      notify("error", "Erro ao salvar alterações: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSearchTmdbForMedia = async () => {
    const query = editingMediaForm.title.trim();
    if (!query) {
      notify("info", "Digite um título para pesquisar no TMDB.");
      return;
    }

    setSearchingTmdb(true);
    setTmdbSearchResults([]);
    try {
      const res = await fetch(`/api/tmdb/search?query=${encodeURIComponent(query)}`);
      const data = await res.json();
      if (res.ok && data.success) {
        setTmdbSearchResults(data.results || []);
        if ((data.results || []).length === 0) {
          notify("info", `Nenhum resultado no TMDB para "${query}".`);
        }
      } else {
        notify("error", data.error || "Erro ao buscar no TMDB.");
      }
    } catch (err: any) {
      notify("error", "Erro de conexão com o TMDB: " + err.message);
    } finally {
      setSearchingTmdb(false);
    }
  };

  const handleSelectTmdbResult = (item: any) => {
    setEditingMediaForm((prev) => ({
      ...prev,
      title: item.title,
      type: item.isTv ? "Série" : "Filme",
      backdropUrl: item.backdrop || item.poster || prev.backdropUrl,
      description: item.overview || prev.description,
    }));
    setTmdbSearchResults([]);
  };

  const renderTreeItem = (node: TreeNode, depth = 0) => {
    const isExpanded = expandedNodes.has(node.path);
    const hasChildren = node.children && node.children.length > 0;
    const isActive = currentPath === node.path;
    const isOver = dragOverPath === node.path;

    return (
      <div key={node.path} className="select-none">
        <div
          onClick={() => browseFolder(node.path)}
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onDragEnter={() => setDragOverPath(node.path)}
          onDragLeave={() => setDragOverPath(null)}
          onDrop={(e) => handleDropOnFolder(e, node.path)}
          style={{ paddingLeft: `${depth * 14 + 8}px` }}
          className={`group flex items-center justify-between py-1.5 pr-2 rounded-lg text-xs transition cursor-pointer border ${
            isActive
              ? "bg-indigo-500/15 text-indigo-200 border-indigo-500/40 font-semibold"
              : isOver
                ? "bg-indigo-950/70 border-dashed border-indigo-400 text-white"
                : "hover:bg-[#191D24] text-slate-400 hover:text-slate-100 border-transparent"
          }`}
        >
          <div className="flex items-center gap-1.5 truncate min-w-0 flex-1 mr-1">
            {hasChildren ? (
              <button
                type="button"
                onClick={(e) => toggleNodeExpanded(node.path, e)}
                className="p-0.5 hover:text-white rounded text-slate-500 transition cursor-pointer"
                aria-label={isExpanded ? "Recolher pasta" : "Expandir pasta"}
              >
                {isExpanded ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
              </button>
            ) : (
              <span className="w-4 inline-block shrink-0" />
            )}

            <Folder
              className={`w-3.5 h-3.5 shrink-0 ${
                isActive ? "text-indigo-400 fill-indigo-400/20" : "text-amber-500/80 fill-amber-500/10"
              }`}
            />
            <span className="truncate">{node.name}</span>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            {node.itemsCount > 0 && (
              <span className="text-[11px] font-mono text-slate-500 tabular-nums px-1">
                {node.itemsCount}
              </span>
            )}

            <div className="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 transition">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenCreateModal(node.path);
                }}
                title="Criar subpasta"
                className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-indigo-300 rounded cursor-pointer"
              >
                <Plus className="w-3 h-3" />
              </button>
              {node.path !== "/" && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setRenamingItem({ name: node.name, path: node.path });
                      setRenameNewName(node.name);
                    }}
                    title="Renomear pasta"
                    className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-white rounded cursor-pointer"
                  >
                    <Edit className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      requestDeleteItem({ name: node.name, path: node.path, isFolder: true });
                    }}
                    title="Excluir pasta"
                    className="p-1 hover:bg-rose-950/80 text-slate-500 hover:text-rose-400 rounded cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {hasChildren && isExpanded && (
          <div className="flex flex-col mt-0.5 border-l border-[#252A33] ml-3.5">
            {node.children.map((child) => renderTreeItem(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const renderTreePicker = (node: TreeNode, depth = 0) => {
    const isSelected = selectedDestinationPath === node.path;
    const hasChildren = node.children && node.children.length > 0;

    return (
      <div key={node.path}>
        <div
          onClick={() => setSelectedDestinationPath(node.path)}
          style={{ paddingLeft: `${depth * 16 + 10}px` }}
          className={`flex items-center justify-between py-2 pr-3 rounded-lg text-xs transition cursor-pointer border ${
            isSelected
              ? "bg-indigo-600 text-white font-semibold border-indigo-500"
              : "hover:bg-[#191D24] text-slate-300 border-transparent"
          }`}
        >
          <div className="flex items-center gap-2 truncate">
            <Folder className={`w-4 h-4 shrink-0 ${isSelected ? "text-white fill-white/20" : "text-amber-400"}`} />
            <span className="truncate">{node.name}</span>
          </div>
          <span className={`text-[11px] font-mono tabular-nums ${isSelected ? "text-indigo-100" : "text-slate-500"}`}>
            {node.totalItemsCount}
          </span>
        </div>
        {hasChildren && (
          <div className="flex flex-col gap-0.5 mt-0.5 border-l border-[#252A33] ml-4">
            {node.children.map((child) => renderTreePicker(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const pendingDurationCount = useMemo(
    () => files.filter((f) => f.durationNeedsAttention).length,
    [files]
  );

  return (
    <div
      className="bg-[#0D0F13] border border-[#252A33] rounded-xl p-5 lg:p-6 flex flex-col gap-5 relative"
      id="file-explorer-container"
    >
      {/* TOP HEADER */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 border-b border-[#252A33] pb-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#13161B] border border-[#252A33] flex items-center justify-center text-indigo-400 shrink-0">
            <FolderTree className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-semibold text-slate-100 tracking-tight">
              Explorador de Arquivos e Pastas
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Organize diretórios, vincule links diretos, gerencie metadados TMDB e envie seleções para a grade.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => handleOpenCreateModal(currentPath)}
            className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-3.5 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <FolderPlus className="w-4 h-4" />
            <span>Nova Subpasta</span>
          </button>

          <button
            type="button"
            onClick={() => setShowManualModal(true)}
            className="bg-[#13161B] hover:bg-[#191D24] text-slate-200 border border-[#252A33] font-medium px-3.5 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <LinkIcon className="w-4 h-4 text-sky-400" />
            <span>Vincular Link / Disco</span>
          </button>

          <label className="bg-[#13161B] hover:bg-[#191D24] text-slate-200 border border-[#252A33] font-medium px-3.5 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer">
            {uploadingFile ? <Loader2 className="w-4 h-4 animate-spin text-indigo-400" /> : <Plus className="w-4 h-4 text-indigo-400" />}
            <span>{uploadingFile ? "Enviando..." : "Upload Vídeo"}</span>
            <input type="file" accept="video/*" className="hidden" onChange={handleFileUpload} disabled={uploadingFile} />
          </label>

          <button
            type="button"
            onClick={() => setShowBatchBreaksModal(true)}
            className="bg-[#13161B] hover:bg-[#191D24] text-slate-200 border border-[#252A33] font-medium px-3.5 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <Scissors className="w-4 h-4 text-amber-400" />
            <span>Detectar Intervalos</span>
          </button>

          <button
            type="button"
            onClick={() => handleAddFolderToPlaylist(currentPath, false)}
            className="bg-emerald-600 hover:bg-emerald-500 text-white font-medium px-3.5 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
            title="Adicionar todas as mídias desta pasta à grade"
          >
            <Film className="w-4 h-4" />
            <span>Pasta na Grade</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTmdbModal(true)}
            className="bg-[#13161B] hover:bg-[#191D24] text-slate-200 border border-[#252A33] font-medium px-3.5 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
          >
            <Sparkles className="w-4 h-4 text-amber-400" />
            <span>TMDB / Debrid</span>
          </button>

          <button
            type="button"
            onClick={handleSyncDebrid}
            disabled={syncingDebrid}
            className="bg-[#13161B] hover:bg-[#191D24] text-slate-300 border border-[#252A33] font-medium px-3 py-2 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingDebrid ? "animate-spin text-indigo-400" : "text-slate-400"}`} />
            <span>{syncingDebrid ? "Sincronizando..." : "Sync Debrid"}</span>
          </button>
        </div>
      </div>

      {/* BREADCRUMB & VIEW SWITCHER */}
      <div className="bg-[#13161B] border border-[#252A33] rounded-xl px-3.5 py-2.5 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 overflow-x-auto py-0.5 text-xs">
          {parentPath && (
            <button
              type="button"
              onClick={() => browseFolder(parentPath)}
              title="Subir um nível"
              className="p-1.5 rounded-lg bg-[#0D0F13] hover:bg-[#191D24] text-slate-300 hover:text-white border border-[#252A33] transition mr-1 cursor-pointer"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
          )}

          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <React.Fragment key={crumb.path}>
                {idx > 0 && <ChevronRight className="w-3.5 h-3.5 text-slate-600 shrink-0" />}
                <button
                  type="button"
                  onClick={() => browseFolder(crumb.path)}
                  className={`px-2.5 py-1 rounded-md transition font-medium truncate max-w-[200px] cursor-pointer ${
                    isLast
                      ? "bg-indigo-500/15 text-indigo-300 border border-indigo-500/30"
                      : "hover:bg-[#191D24] text-slate-400 hover:text-slate-100"
                  }`}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            );
          })}

          <button
            type="button"
            onClick={() => {
              navigator.clipboard.writeText(currentPath);
              notify("info", `Caminho copiado: ${currentPath}`);
            }}
            title="Copiar caminho da pasta"
            className="p-1.5 rounded-md hover:bg-[#191D24] text-slate-500 hover:text-slate-200 ml-1 cursor-pointer"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div className="text-xs font-mono text-slate-400 tabular-nums flex items-center gap-2">
            <span>{subfolders.length} subpastas</span>
            <span className="text-slate-600">·</span>
            <span>{totalMediaInFolder} mídias</span>
            <span className="text-slate-600">·</span>
            <span className="text-slate-200">{formatDuration(totalDurationInFolder)}</span>
          </div>

          <div className="inline-flex rounded-lg border border-[#252A33] bg-[#0D0F13] p-0.5">
            <button
              type="button"
              onClick={() => setViewMode("grid")}
              className={`px-2.5 py-1 rounded-md text-xs inline-flex items-center gap-1.5 transition cursor-pointer ${
                viewMode === "grid"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Visualização em Grade"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Grade</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode("list")}
              className={`px-2.5 py-1 rounded-md text-xs inline-flex items-center gap-1.5 transition cursor-pointer ${
                viewMode === "list"
                  ? "bg-indigo-600 text-white"
                  : "text-slate-400 hover:text-slate-200"
              }`}
              title="Visualização em Lista"
            >
              <List className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Lista</span>
            </button>
          </div>
        </div>
      </div>

      {/* FILTER & SEARCH TOOLBAR */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Buscar pasta ou mídia nesta visualização..."
            className="w-full bg-[#13161B] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2 pl-9 pr-8 text-xs text-slate-100 placeholder-slate-500 focus:outline-none"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm("")}
              className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-200 cursor-pointer"
              aria-label="Limpar busca"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center rounded-lg border border-[#252A33] bg-[#13161B] p-0.5 overflow-x-auto">
            {["ALL", "Filme", "Série", "Anime", "Música"].map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition whitespace-nowrap cursor-pointer ${
                  selectedCategory === cat
                    ? "bg-indigo-600 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {cat === "ALL" ? "Todas" : cat}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowPendingDurationOnly(!showPendingDurationOnly)}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium transition inline-flex items-center gap-1.5 border cursor-pointer tabular-nums ${
              showPendingDurationOnly
                ? "bg-amber-500/15 text-amber-300 border-amber-500/40"
                : "bg-[#13161B] text-slate-400 border-[#252A33] hover:text-slate-200"
            }`}
          >
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400" />
            <span>Pendentes ({pendingDurationCount})</span>
          </button>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="bg-[#13161B] border border-[#252A33] text-slate-200 text-xs rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-indigo-500 cursor-pointer"
          >
            <option value="name-asc">Nome (A → Z)</option>
            <option value="name-desc">Nome (Z → A)</option>
            <option value="duration-desc">Maior Duração</option>
            <option value="duration-asc">Menor Duração</option>
            <option value="date-desc">Mais Recentes</option>
          </select>
        </div>
      </div>

      {/* ERROR NOTICE */}
      {error && (
        <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* MAIN TWO-PANEL WORKSPACE */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 min-h-[520px]">
        {/* LEFT COLUMN: FOLDER TREE */}
        <aside className="lg:col-span-3 bg-[#13161B] border border-[#252A33] rounded-xl p-3.5 flex flex-col gap-3">
          <div className="flex items-center justify-between border-b border-[#252A33] pb-2.5">
            <span className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase flex items-center gap-1.5">
              <FolderTree className="w-3.5 h-3.5 text-indigo-400" />
              <span>Diretórios</span>
            </span>
            <button
              type="button"
              onClick={() => handleOpenCreateModal("/")}
              title="Criar pasta na raiz"
              className="p-1 hover:bg-[#191D24] rounded text-slate-400 hover:text-indigo-300 transition cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto max-h-[600px] pr-1 space-y-0.5">
            {folderTree ? (
              renderTreeItem(folderTree)
            ) : (
              <div className="py-8 text-center text-xs text-slate-500">Carregando diretórios...</div>
            )}
          </div>

          <div className="border-t border-[#252A33] pt-3">
            <button
              type="button"
              onClick={() => handleOpenCreateModal(currentPath)}
              className="w-full bg-[#0D0F13] hover:bg-[#191D24] text-indigo-300 border border-[#252A33] py-2 rounded-lg text-xs font-medium transition inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5 text-indigo-400" />
              <span>Nova Subpasta Aqui</span>
            </button>
          </div>
        </aside>

        {/* RIGHT COLUMN: CONTENT AREA */}
        <section className="lg:col-span-9 flex flex-col gap-5 min-w-0">
          {/* BULK ACTION BAR */}
          {selectedPaths.length > 0 && (
            <div className="bg-[#161B26] border border-indigo-500/40 px-4 py-3 rounded-xl flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 text-slate-100">
                <CheckboxControl
                  checked={true}
                  label="Limpar seleção atual"
                  onToggle={() => setSelectedPaths([])}
                />
                <div className="text-xs font-medium tabular-nums">
                  <span className="text-indigo-300 font-semibold">{selectedPaths.length}</span>{" "}
                  selecionado(s)
                  <span className="text-slate-400 ml-1.5">
                    ({selectedFileCount} mídia{selectedFileCount === 1 ? "" : "s"}
                    {selectedFolderCount > 0 ? `, ${selectedFolderCount} pasta${selectedFolderCount === 1 ? "" : "s"}` : ""})
                  </span>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => handleBulkAddToPlaylist()}
                  disabled={actionLoading}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-medium px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <ListPlus className="w-3.5 h-3.5" />
                  <span>Adicionar à Grade</span>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    const targets = selectedPaths.map((p) => {
                      const sf = subfolders.find((s) => s.path === p);
                      const fl = files.find((f) => f.id === p);
                      return { path: p, name: sf ? sf.name : fl ? fl.name : p };
                    });
                    handleOpenMoveModal(targets);
                  }}
                  disabled={actionLoading}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <Move className="w-3.5 h-3.5" />
                  <span>Mover...</span>
                </button>

                {selectedFileCount > 0 && (
                  <div className="inline-flex items-center gap-1 bg-[#0D0F13] border border-[#252A33] rounded-lg px-2 py-1">
                    <Tag className="w-3.5 h-3.5 text-slate-400" />
                    <select
                      value={bulkCategoryValue}
                      onChange={(e) => {
                        const next = e.target.value;
                        setBulkCategoryValue(next);
                        if (next) void handleBulkChangeCategory(next);
                      }}
                      disabled={actionLoading}
                      aria-label="Alterar categoria dos arquivos selecionados"
                      className="bg-transparent text-xs text-slate-200 focus:outline-none cursor-pointer"
                    >
                      <option value="" className="bg-[#13161B]">Alterar categoria...</option>
                      <option value="Filme" className="bg-[#13161B]">Filme</option>
                      <option value="Série" className="bg-[#13161B]">Série</option>
                      <option value="Anime" className="bg-[#13161B]">Anime</option>
                      <option value="Música" className="bg-[#13161B]">Música</option>
                      <option value="Programa" className="bg-[#13161B]">Programa</option>
                      <option value="Institucional" className="bg-[#13161B]">Institucional</option>
                    </select>
                  </div>
                )}

                {selectedFileCount > 0 && (
                  <>
                    <button
                      type="button"
                      onClick={handleBulkDetectDuration}
                      disabled={actionLoading}
                      className="bg-[#13161B] hover:bg-[#191D24] border border-[#252A33] text-sky-300 font-medium px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>Sondar Duração</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleBulkAnalyzePython}
                      disabled={actionLoading}
                      className="bg-[#13161B] hover:bg-[#191D24] border border-emerald-500/40 text-emerald-300 font-medium px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                    >
                      <Activity className="w-3.5 h-3.5" />
                      <span>Analisar (Python)</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={requestBulkDelete}
                  disabled={actionLoading}
                  className="bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 font-medium px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Excluir</span>
                </button>

                <button
                  type="button"
                  onClick={() => setSelectedPaths([])}
                  className="text-slate-400 hover:text-white px-2.5 py-1.5 rounded-lg text-xs font-medium transition cursor-pointer"
                >
                  Limpar
                </button>
              </div>
            </div>
          )}

          {/* SUBFOLDERS SECTION */}
          <div>
            <div className="flex items-center justify-between border-b border-[#252A33] pb-2.5 mb-3">
              <div className="flex items-center gap-2.5">
                <Folder className="w-4 h-4 text-amber-400" />
                <span className="text-xs font-semibold tracking-wider text-slate-300 uppercase tabular-nums">
                  Subpastas ({filteredSubfolders.length})
                </span>
                {filteredSubfolders.length > 0 && (
                  <button
                    type="button"
                    onClick={handleToggleSelectAllSubfolders}
                    className="text-xs text-indigo-400 hover:text-indigo-300 font-medium cursor-pointer"
                  >
                    {allFoldersSelected ? "Desmarcar pastas" : "Selecionar pastas"}
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => handleOpenCreateModal(currentPath)}
                className="text-xs text-indigo-400 hover:text-indigo-300 inline-flex items-center gap-1 font-medium cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nova Subpasta</span>
              </button>
            </div>

            {filteredSubfolders.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed border-[#252A33] text-center text-xs text-slate-500">
                Nenhuma subpasta neste diretório.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {filteredSubfolders.map((subfolder) => {
                  const isSelected = selectedPaths.includes(subfolder.path);
                  const isDragOver = dragOverPath === subfolder.path;

                  return (
                    <div
                      key={subfolder.path}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(
                          "application/json",
                          JSON.stringify({
                            path: subfolder.path,
                            name: subfolder.name,
                            type: "folder",
                          })
                        );
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                      }}
                      onDragEnter={() => setDragOverPath(subfolder.path)}
                      onDragLeave={() => setDragOverPath(null)}
                      onDrop={(e) => handleDropOnFolder(e, subfolder.path)}
                      className={`group p-3.5 rounded-xl border transition flex flex-col justify-between select-none ${
                        isDragOver
                          ? "bg-indigo-950/60 border-dashed border-indigo-400"
                          : isSelected
                            ? "bg-indigo-500/10 border-indigo-500/60"
                            : "bg-[#13161B] hover:bg-[#191D24] border-[#252A33]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2.5">
                        <div
                          onClick={() => browseFolder(subfolder.path)}
                          className="flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer"
                        >
                          <Folder className="w-7 h-7 text-amber-400 fill-amber-400/15 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <h4 className="text-xs font-semibold text-slate-100 group-hover:text-indigo-300 truncate transition">
                              {subfolder.name}
                            </h4>
                            <p className="text-[11px] text-slate-500 font-mono tabular-nums mt-0.5">
                              {subfolder.itemsCount} mídias · {subfolder.subfoldersCount} subpastas
                            </p>
                          </div>
                        </div>

                        <CheckboxControl
                          checked={isSelected}
                          label={`Selecionar pasta ${subfolder.name}`}
                          onToggle={() => handleToggleSelect(subfolder.path)}
                        />
                      </div>

                      <div className="mt-3 pt-2.5 border-t border-[#252A33]/70 flex items-center justify-between text-[11px] font-mono">
                        <span className="text-slate-500 tabular-nums">
                          {subfolder.totalDuration > 0 ? formatShortDuration(subfolder.totalDuration) : "Vazia"}
                        </span>

                        <div className="flex items-center gap-1 opacity-80 group-hover:opacity-100 transition">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenCreateModal(subfolder.path);
                            }}
                            title="Criar subpasta dentro"
                            className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-indigo-300 rounded cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAddFolderToPlaylist(subfolder.path, true);
                            }}
                            title="Adicionar pasta à grade"
                            className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-emerald-400 rounded cursor-pointer"
                          >
                            <ListPlus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenMoveModal([{ path: subfolder.path, name: subfolder.name }]);
                            }}
                            title="Mover pasta"
                            className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-indigo-400 rounded cursor-pointer"
                          >
                            <Move className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setRenamingItem({ name: subfolder.name, path: subfolder.path });
                              setRenameNewName(subfolder.name);
                            }}
                            title="Renomear pasta"
                            className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-white rounded cursor-pointer"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              requestDeleteItem({ name: subfolder.name, path: subfolder.path, isFolder: true });
                            }}
                            title="Excluir pasta"
                            className="p-1 hover:bg-rose-950/70 text-slate-500 hover:text-rose-400 rounded cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* MEDIA FILES SECTION */}
          <div>
            <div className="flex items-center justify-between border-b border-[#252A33] pb-2.5 mb-3 gap-2 flex-wrap">
              <div className="flex items-center gap-2.5">
                <Video className="w-4 h-4 text-indigo-400" />
                <span className="text-xs font-semibold tracking-wider text-slate-300 uppercase tabular-nums">
                  Mídias ({filteredFiles.length})
                </span>
                {filteredFiles.length > 0 && (
                  <button
                    type="button"
                    onClick={handleToggleSelectAllFiles}
                    className="text-xs text-indigo-400 hover:text-indigo-300 font-medium cursor-pointer"
                  >
                    {allFilesSelected ? "Desmarcar todas" : "Selecionar todas"}
                  </button>
                )}
              </div>

              <div className="flex items-center gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={handleBulkAnalyzePython}
                  disabled={actionLoading || filteredFiles.length === 0}
                  className="text-xs text-emerald-300 hover:text-emerald-200 inline-flex items-center gap-1.5 font-medium cursor-pointer disabled:opacity-40"
                  title="Analisar EBU R128, codecs e integridade via Python"
                >
                  <Activity className="w-3.5 h-3.5 text-emerald-400" />
                  <span>Analisar Mídias (Python)</span>
                </button>
                <button
                  type="button"
                  onClick={handleBulkDetectDuration}
                  disabled={actionLoading || files.length === 0}
                  className="text-xs text-slate-300 hover:text-white inline-flex items-center gap-1.5 font-medium cursor-pointer disabled:opacity-40"
                  title="Sondar duração de todas as mídias desta pasta com FFprobe"
                >
                  <RefreshCw className={`w-3.5 h-3.5 text-indigo-400 ${actionLoading ? "animate-spin" : ""}`} />
                  <span>Sondar Duração</span>
                </button>
              </div>
            </div>

            {loading ? (
              <div className="py-16 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-400" />
                <span>Carregando mídias...</span>
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="p-10 rounded-xl border border-dashed border-[#252A33] text-center text-xs text-slate-500 flex flex-col items-center justify-center gap-2">
                <Video className="w-8 h-8 text-slate-600" />
                <span className="text-slate-300 font-medium">Nenhuma mídia encontrada nesta pasta</span>
                <span>Use &ldquo;Vincular Link / Disco&rdquo;, envie um arquivo ou arraste mídias para cá.</span>
              </div>
            ) : viewMode === "grid" ? (
              /* GRID VIEW */
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4">
                {filteredFiles.map((file) => {
                  const isSelected = selectedPaths.includes(file.id);

                  return (
                    <div
                      key={file.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(
                          "application/json",
                          JSON.stringify({
                            path: file.id,
                            name: file.name,
                            type: "file",
                          })
                        );
                      }}
                      className={`group rounded-xl border overflow-hidden flex flex-col justify-between transition ${
                        isSelected
                          ? "bg-indigo-500/10 border-indigo-500/70"
                          : "bg-[#13161B] hover:bg-[#191D24] border-[#252A33]"
                      }`}
                    >
                      {/* Thumbnail Container */}
                      <div
                        onClick={() => setPreviewMedia(file)}
                        className="relative aspect-video bg-[#090B0E] overflow-hidden flex items-center justify-center border-b border-[#252A33] cursor-pointer"
                      >
                        {(file.backdropUrl || file.posterUrl) && !brokenThumbs[file.id] ? (
                          <img
                            src={file.backdropUrl || file.posterUrl}
                            alt={file.name}
                            onError={() => setBrokenThumbs((prev) => ({ ...prev, [file.id]: true }))}
                            className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="flex flex-col items-center justify-center text-slate-600 gap-1">
                            <Video className="w-8 h-8" />
                            <span className="text-[10px] font-mono uppercase">{file.ext || ".mp4"}</span>
                          </div>
                        )}

                        {/* Top-Left Metadata Tags */}
                        <div className="absolute top-2 left-2 z-20 flex items-center gap-1">
                          <span className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-black/80 text-slate-100 border border-white/10 uppercase">
                            {file.type || "Filme"}
                          </span>
                          {file.ratingTag && (
                            <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-amber-500 text-black">
                              {file.ratingTag}
                            </span>
                          )}
                          {file.metadataJsonPath && (
                            <a
                              href={file.metadataJsonPath}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Metadados .JSON TMDB vinculados"
                              onClick={(e) => e.stopPropagation()}
                              className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-indigo-600/90 hover:bg-indigo-500 text-white inline-flex items-center gap-0.5"
                            >
                              <FileText className="w-2.5 h-2.5" />
                              <span>.JSON</span>
                            </a>
                          )}
                        </div>

                        {/* Top-Right Working Checkbox */}
                        <div className="absolute top-2 right-2 z-20">
                          <CheckboxControl
                            checked={isSelected}
                            label={`Selecionar ${file.name}`}
                            onToggle={(e) => handleToggleSelect(file.id, e, true)}
                          />
                        </div>

                        {/* Bottom-Right Duration */}
                        <div className="absolute bottom-2 right-2 z-20 bg-black/80 px-2 py-0.5 rounded text-[11px] font-mono text-slate-100 border border-white/10 inline-flex items-center gap-1 tabular-nums">
                          <Clock className="w-3 h-3 text-slate-400" />
                          <span>{formatShortDuration(file.duration)}</span>
                          {file.durationNeedsAttention && (
                            <AlertTriangle
                              className="w-3 h-3 text-amber-400 ml-0.5"
                              aria-label="Duração precisa de verificação"
                            />
                          )}
                        </div>

                        {/* Non-Blocking Center Play Hover Overlay */}
                        <div className="absolute inset-0 z-10 bg-black/45 opacity-0 group-hover:opacity-100 transition flex items-center justify-center pointer-events-none">
                          <div className="w-10 h-10 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-lg transform group-hover:scale-105 transition">
                            <Play className="w-5 h-5 ml-0.5" />
                          </div>
                        </div>
                      </div>

                      {/* Card Body */}
                      <div className="p-3 flex flex-col justify-between flex-1 gap-2">
                        <div>
                          <h4
                            onClick={() => setPreviewMedia(file)}
                            className="text-xs font-semibold text-slate-100 truncate hover:text-indigo-300 transition cursor-pointer"
                            title={file.name}
                          >
                            {file.name}
                          </h4>
                          {file.description && (
                            <p className="text-[11px] text-slate-400 line-clamp-2 mt-1 leading-relaxed">
                              {file.description}
                            </p>
                          )}
                        </div>

                        <div className="pt-2 border-t border-[#252A33]/70 flex items-center justify-between">
                          <span className="text-[11px] font-mono text-slate-500 truncate max-w-[90px]">
                            {file.ext || ".mp4"}
                          </span>

                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => void handleAnalyzePython(file.id, true)}
                              disabled={Boolean(analyzingIds[file.id])}
                              title="Analisar EBU R128 e integridade (Python)"
                              className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-emerald-400 rounded cursor-pointer disabled:opacity-40"
                            >
                              {analyzingIds[file.id] ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                              ) : (
                                <Activity className="w-3.5 h-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleBulkAddToPlaylist([file.id])}
                              title="Adicionar à grade"
                              className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-emerald-400 rounded cursor-pointer"
                            >
                              <ListPlus className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleStartEditMedia(file)}
                              title="Editar metadados e cortes"
                              className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-white rounded cursor-pointer"
                            >
                              <Edit className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleOpenMoveModal([{ path: file.id, name: file.name }])}
                              title="Mover arquivo"
                              className="p-1 hover:bg-[#252A33] text-slate-400 hover:text-indigo-400 rounded cursor-pointer"
                            >
                              <Move className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => requestDeleteItem({ name: file.name, path: file.id, isFolder: false })}
                              title="Excluir mídia"
                              className="p-1 hover:bg-rose-950/70 text-slate-500 hover:text-rose-400 rounded cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              /* BROADCAST LIST VIEW (DEFAULT): Thumbnail 16:9 + Metadados + EBU R128/Integridade + Ações Rápidas */
              <div className="bg-[#12151C] border border-[#242936] rounded-xl overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-[#0A0C10] border-b border-[#242936] text-[11px] font-semibold text-slate-400 uppercase tracking-wider">
                    <tr>
                      <th className="px-3 py-2.5 w-10 text-left">
                        <CheckboxControl
                          checked={allFilesSelected}
                          indeterminate={someFilesSelected}
                          label="Selecionar todas as mídias visíveis"
                          onToggle={() => handleToggleSelectAllFiles()}
                        />
                      </th>
                      <th className="px-3 py-2.5 text-left">Mídia / Metadados</th>
                      <th className="px-3 py-2.5 w-48 text-left">Áudio R128 &amp; Sinal (Python)</th>
                      <th className="px-3 py-2.5 w-28 text-left">Categoria</th>
                      <th className="px-3 py-2.5 w-24 text-right">Duração</th>
                      <th className="px-3 py-2.5 w-44 text-right">Ações Rápidas</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#242936]/80">
                    {filteredFiles.map((file) => {
                      const isSelected = selectedPaths.includes(file.id);
                      const report = pythonReports[file.id];
                      const isAnalyzing = Boolean(analyzingIds[file.id]);
                      const thumbSrc = file.backdropUrl || file.posterUrl;

                      return (
                        <tr
                          key={file.id}
                          draggable
                          onDragStart={(e) => {
                            e.dataTransfer.setData(
                              "application/json",
                              JSON.stringify({
                                path: file.id,
                                name: file.name,
                                type: "file",
                              })
                            );
                          }}
                          className={`group transition-colors ${
                            isSelected ? "bg-indigo-500/10 text-indigo-100" : "hover:bg-[#181C25] text-slate-200"
                          }`}
                        >
                          <td className="px-3 py-2.5 align-middle">
                            <CheckboxControl
                              checked={isSelected}
                              label={`Selecionar ${file.name}`}
                              onToggle={(e) => handleToggleSelect(file.id, e, true)}
                            />
                          </td>

                          <td className="px-3 py-2.5 align-middle min-w-[260px]">
                            <div
                              onClick={() => setPreviewMedia(file)}
                              className="flex items-center gap-3 cursor-pointer"
                            >
                              <div className="relative w-16 h-9 rounded-md overflow-hidden bg-[#0A0C10] border border-[#242936] shrink-0 flex items-center justify-center">
                                {thumbSrc && !brokenThumbs[file.id] ? (
                                  <img
                                    src={thumbSrc}
                                    alt={file.name}
                                    onError={() =>
                                      setBrokenThumbs((prev) => ({ ...prev, [file.id]: true }))
                                    }
                                    className="w-full h-full object-cover"
                                    referrerPolicy="no-referrer"
                                  />
                                ) : (
                                  <Video className="w-4 h-4 text-slate-600" />
                                )}
                              </div>

                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-semibold text-slate-100 group-hover:text-indigo-300 truncate max-w-[300px] transition">
                                    {file.name}
                                  </span>
                                  {file.ratingTag && (
                                    <span className="px-1.5 py-0.5 rounded bg-amber-500 text-black text-[10px] font-bold font-mono shrink-0">
                                      {file.ratingTag}
                                    </span>
                                  )}
                                  {file.metadataJsonPath && (
                                    <a
                                      href={file.metadataJsonPath}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      title="Arquivo de metadados .JSON TMDB"
                                      onClick={(e) => e.stopPropagation()}
                                      className="text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded bg-indigo-600/80 hover:bg-indigo-500 text-white inline-flex items-center gap-0.5 shrink-0"
                                    >
                                      <FileText className="w-2.5 h-2.5" />
                                      <span>.JSON</span>
                                    </a>
                                  )}
                                  {file.durationNeedsAttention && (
                                    <AlertTriangle
                                      className="w-3.5 h-3.5 text-amber-400 shrink-0"
                                      aria-label="Duração precisa de atenção"
                                    />
                                  )}
                                </div>
                                <div className="text-[11px] font-mono text-slate-500 truncate mt-0.5">
                                  {file.ext || ".mp4"}
                                  {file.breaks && file.breaks.length > 0
                                    ? ` · ${file.breaks.length} int.`
                                    : ""}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="px-3 py-2.5 align-middle">
                            {report ? (
                              <div
                                className="flex flex-col gap-0.5 font-mono text-[11px]"
                                title={
                                  report.notes?.length
                                    ? report.notes.join(" | ")
                                    : "Integridade do sinal validada"
                                }
                              >
                                <div className="flex items-center gap-1.5">
                                  <span
                                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
                                      report.integrityStatus === "ok"
                                        ? "bg-emerald-950/60 text-emerald-300 border border-emerald-700/40"
                                        : report.integrityStatus === "warning"
                                          ? "bg-amber-950/60 text-amber-300 border border-amber-700/40"
                                          : "bg-rose-950/60 text-rose-300 border border-rose-700/40"
                                    }`}
                                  >
                                    {report.integrityStatus === "ok" ? (
                                      <ShieldCheck className="w-3 h-3" />
                                    ) : (
                                      <AlertTriangle className="w-3 h-3" />
                                    )}
                                    {report.integrityStatus}
                                  </span>
                                  {report.integratedLufs !== null && (
                                    <span className="text-slate-200 inline-flex items-center gap-1 tabular-nums">
                                      <Volume2 className="w-3 h-3 text-slate-400" />
                                      {report.integratedLufs} LUFS
                                    </span>
                                  )}
                                </div>
                                <span className="text-[10px] text-slate-500 truncate">
                                  {report.videoCodec || "?"} ·{" "}
                                  {report.width ? `${report.width}x${report.height}` : "?"} ·{" "}
                                  {report.fps ? `${report.fps}fps` : "?"}
                                </span>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => void handleAnalyzePython(file.id, true)}
                                disabled={isAnalyzing}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#0A0C10] hover:bg-[#242936] border border-[#242936] text-slate-300 hover:text-emerald-300 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                              >
                                {isAnalyzing ? (
                                  <Loader2 className="w-3 h-3 animate-spin text-emerald-400" />
                                ) : (
                                  <Activity className="w-3 h-3 text-emerald-400" />
                                )}
                                <span>{isAnalyzing ? "Analisando..." : "Analisar"}</span>
                              </button>
                            )}
                          </td>

                          <td className="px-3 py-2.5 align-middle">
                            <span className="px-2 py-0.5 rounded bg-[#0A0C10] border border-[#242936] text-[11px] text-slate-300">
                              {file.type || "Filme"}
                            </span>
                          </td>

                          <td className="px-3 py-2.5 align-middle text-right font-mono text-slate-200 tabular-nums">
                            {formatShortDuration(file.duration)}
                          </td>

                          <td className="px-3 py-2.5 align-middle text-right">
                            <div className="inline-flex items-center justify-end gap-1">
                              <button
                                type="button"
                                onClick={() => void handleAnalyzePython(file.id, true)}
                                disabled={isAnalyzing}
                                title="Reanalisar com Python (EBU R128 + Integridade)"
                                className="p-1.5 hover:bg-[#242936] text-slate-400 hover:text-emerald-400 rounded cursor-pointer disabled:opacity-40"
                              >
                                {isAnalyzing ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin text-emerald-400" />
                                ) : (
                                  <Activity className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleBulkAddToPlaylist([file.id])}
                                title="Adicionar à grade"
                                className="p-1.5 hover:bg-[#242936] text-slate-400 hover:text-emerald-400 rounded cursor-pointer"
                              >
                                <ListPlus className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStartEditMedia(file)}
                                title="Editar metadados e intervalos"
                                className="p-1.5 hover:bg-[#242936] text-slate-400 hover:text-white rounded cursor-pointer"
                              >
                                <Edit className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOpenMoveModal([{ path: file.id, name: file.name }])}
                                title="Mover pasta"
                                className="p-1.5 hover:bg-[#242936] text-slate-400 hover:text-indigo-400 rounded cursor-pointer"
                              >
                                <Move className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => requestDeleteItem({ name: file.name, path: file.id, isFolder: false })}
                                title="Excluir mídia"
                                className="p-1.5 hover:bg-rose-950/70 text-slate-500 hover:text-rose-400 rounded cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* ========================================================= */}
      {/* MODAL: CONFIRMAÇÃO DE EXCLUSÃO                            */}
      {/* ========================================================= */}
      {confirmDialog && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-rose-500/15 border border-rose-500/30 flex items-center justify-center text-rose-400 shrink-0">
                <AlertTriangle className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h4 className="text-sm font-semibold text-white">{confirmDialog.title}</h4>
                <p className="text-xs text-slate-400 leading-relaxed">{confirmDialog.description}</p>
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#252A33]">
              <button
                type="button"
                onClick={() => setConfirmDialog(null)}
                disabled={actionLoading}
                className="px-4 py-2 rounded-lg text-xs font-medium text-slate-300 hover:bg-[#191D24] cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void confirmDialog.onConfirm()}
                disabled={actionLoading}
                className="bg-rose-600 hover:bg-rose-500 text-white font-medium px-4 py-2 rounded-lg text-xs transition cursor-pointer disabled:opacity-50"
              >
                {actionLoading ? "Processando..." : confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: CRIAR NOVA SUBPASTA                                */}
      {/* ========================================================= */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#252A33] pb-3">
              <div className="flex items-center gap-2">
                <FolderPlus className="w-5 h-5 text-indigo-400" />
                <h4 className="text-sm font-semibold text-white">Criar Nova Subpasta</h4>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs font-mono text-slate-400 bg-[#0D0F13] p-2.5 rounded-lg border border-[#252A33]">
              Pasta pai: <strong className="text-indigo-300">{createParentPath}</strong>
            </div>

            <form onSubmit={handleCreateFolderSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-300 mb-1.5">
                  Nome da Subpasta
                </label>
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Ex: Temporada 01, Filmes Ação..."
                  className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2.5 px-3 text-xs text-white focus:outline-none"
                  required
                  autoFocus
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="hover:bg-[#191D24] text-slate-300 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-4 py-2 rounded-lg text-xs transition cursor-pointer"
                >
                  {actionLoading ? "Criando..." : "Criar Subpasta"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: MOVER ITENS                                        */}
      {/* ========================================================= */}
      {showMoveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-6 w-full max-w-lg shadow-2xl space-y-4 flex flex-col max-h-[85vh]">
            <div className="flex items-center justify-between border-b border-[#252A33] pb-3 shrink-0">
              <div className="flex items-center gap-2">
                <Move className="w-5 h-5 text-indigo-400" />
                <h4 className="text-sm font-semibold text-white">
                  Mover {movingTargets.length} item(ns)
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setShowMoveModal(false)}
                className="text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-400 shrink-0">
              Selecione a pasta de destino na árvore abaixo:
            </p>

            <div className="flex-1 overflow-y-auto bg-[#0D0F13] p-3 rounded-xl border border-[#252A33] min-h-[260px]">
              {folderTree ? (
                renderTreePicker(folderTree)
              ) : (
                <div className="p-4 text-center text-xs text-slate-500">Carregando árvore...</div>
              )}
            </div>

            <div className="bg-indigo-500/10 border border-indigo-500/30 p-2.5 rounded-lg text-xs font-mono text-indigo-200 shrink-0">
              Destino: <strong>{selectedDestinationPath}</strong>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#252A33] shrink-0">
              <button
                type="button"
                onClick={() => setShowMoveModal(false)}
                className="hover:bg-[#191D24] text-slate-300 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleExecuteMove}
                disabled={actionLoading}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-5 py-2 rounded-lg text-xs transition cursor-pointer"
              >
                {actionLoading ? "Movendo..." : `Mover para "${selectedDestinationPath}"`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: RENOMEAR                                           */}
      {/* ========================================================= */}
      {renamingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <h4 className="text-sm font-semibold text-white">Renomear Item</h4>
            <form onSubmit={handleRenameSubmit} className="space-y-4">
              <input
                type="text"
                value={renameNewName}
                onChange={(e) => setRenameNewName(e.target.value)}
                placeholder="Novo nome"
                className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2.5 px-3 text-xs text-white focus:outline-none"
                required
                autoFocus
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setRenamingItem(null)}
                  className="hover:bg-[#191D24] text-slate-300 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-4 py-2 rounded-lg text-xs transition cursor-pointer"
                >
                  {actionLoading ? "Salvando..." : "Salvar"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: PREVIEW DE VÍDEO                                   */}
      {/* ========================================================= */}
      {previewMedia && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 w-full max-w-3xl shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#252A33] pb-3">
              <div className="flex items-center gap-2.5 truncate">
                <Video className="w-5 h-5 text-indigo-400 shrink-0" />
                <h4 className="text-sm font-semibold text-white truncate">{previewMedia.name}</h4>
              </div>
              <button
                type="button"
                onClick={() => setPreviewMedia(null)}
                className="text-slate-500 hover:text-white p-1 rounded-lg cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="relative aspect-video bg-black rounded-lg overflow-hidden border border-[#252A33]">
              <video
                src={previewMedia.originalUrl || `/api/media/stream-local?path=${encodeURIComponent(previewMedia.path)}`}
                controls
                autoPlay
                className="w-full h-full object-contain"
              />
            </div>

            <div className="flex items-center justify-between text-xs text-slate-400 flex-wrap gap-2">
              <div className="flex items-center gap-3 font-mono tabular-nums">
                <span>
                  Duração: <strong className="text-slate-200">{formatDuration(previewMedia.duration)}</strong>
                </span>
                <span>·</span>
                <span>
                  Categoria: <strong className="text-indigo-300">{previewMedia.type || "Filme"}</strong>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleBulkAddToPlaylist([previewMedia.id])}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white font-medium px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
                >
                  <ListPlus className="w-3.5 h-3.5" />
                  <span>Adicionar à Grade</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const itemToEdit = previewMedia;
                    setPreviewMedia(null);
                    void handleStartEditMedia(itemToEdit);
                  }}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-3 py-1.5 rounded-lg text-xs transition cursor-pointer"
                >
                  Editar Metadados & Cortes
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: VINCULAR VÍDEO / LINK MANUAL                       */}
      {/* ========================================================= */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-6 w-full max-w-lg shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#252A33] pb-3">
              <h4 className="text-sm font-semibold text-white flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-sky-400" />
                <span>Vincular Caminho de Disco / Link</span>
              </h4>
              <button
                type="button"
                onClick={() => setShowManualModal(false)}
                className="text-slate-500 hover:text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-[#0D0F13] border border-[#252A33] p-3 rounded-lg text-xs text-slate-300 leading-relaxed">
              Cole o caminho absoluto no disco (ex:{" "}
              <code className="font-mono text-sky-300">/var/media/video.mp4</code>) ou URL direta HTTP/M3U8 sem duplicar arquivos.
            </div>

            {manualError && (
              <div className="bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs p-3 rounded-lg">
                {manualError}
              </div>
            )}

            <form onSubmit={handleAddManualLink} className="space-y-4 text-xs">
              <div>
                <label className="block text-slate-300 font-medium mb-1">Título do Vídeo</label>
                <input
                  type="text"
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="Ex: Episódio 01, Documentário..."
                  className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2.5 px-3 text-white focus:outline-none"
                  required
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-slate-300 font-medium mb-1">Caminho de Disco ou URL Direta</label>
                <input
                  type="text"
                  value={manualUrl}
                  onChange={(e) => setManualUrl(e.target.value)}
                  placeholder="Ex: /var/media/video.mp4 ou https://servidor/video.mp4"
                  className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2.5 px-3 text-white font-mono focus:outline-none"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-slate-300 font-medium mb-1">Categoria</label>
                  <select
                    value={manualType}
                    onChange={(e) => setManualType(e.target.value)}
                    className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2.5 px-3 text-white focus:outline-none"
                  >
                    <option value="Filme">Filme</option>
                    <option value="Série">Série</option>
                    <option value="Anime">Anime</option>
                    <option value="Música">Música</option>
                    <option value="Programa">Programa</option>
                    <option value="Institucional">Institucional</option>
                  </select>
                </div>

                <div>
                  <label className="block text-slate-300 font-medium mb-1">Duração Estimada</label>
                  <input
                    type="text"
                    value={manualDurationInput}
                    onChange={(e) => setManualDurationInput(e.target.value)}
                    placeholder="Ex: 10:00 ou 600"
                    className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2.5 px-3 text-white font-mono focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[#252A33]">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="hover:bg-[#191D24] text-slate-300 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={addingManualLink}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-4 py-2 rounded-lg text-xs transition cursor-pointer"
                >
                  {addingManualLink ? "Registrando..." : "Adicionar à Pasta"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* TMDB MODAL */}
      {showTmdbModal && (
        <TmdbImporterModal
          targetFolder={currentPath}
          onClose={() => setShowTmdbModal(false)}
          onRefresh={() => {
            if (onRefresh) onRefresh();
            browseFolder(currentPath);
          }}
        />
      )}

      {/* BATCH BREAK DETECTOR MODAL */}
      {showBatchBreaksModal && (
        <BatchBreakDetectorModal
          onClose={() => setShowBatchBreaksModal(false)}
          onUpdated={() => {
            if (onRefresh) onRefresh();
            browseFolder(currentPath);
          }}
        />
      )}

      {/* INLINE MEDIA EDITOR */}
      {editingMedia && (
        <div className="mt-4 border-t border-[#252A33] pt-6 w-full" id="editing-media-section">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl w-full overflow-hidden flex flex-col">
            <div className="flex items-center justify-between border-b border-[#252A33] px-5 py-3.5 bg-[#0D0F13]">
              <div className="flex items-center gap-2.5">
                <Video className="w-4 h-4 text-indigo-400" />
                <h4 className="text-sm font-semibold text-slate-100">
                  Editor de Propriedades da Mídia
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setEditingMedia(null)}
                className="text-slate-400 hover:text-white transition p-1.5 hover:bg-[#191D24] rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-5">
              {isEditingBreaks ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between bg-[#0D0F13] p-3 rounded-lg border border-[#252A33]">
                    <span className="text-xs text-slate-300">
                      Intervalos comerciais de: <strong className="text-emerald-400">{editingMedia.title}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsEditingBreaks(false)}
                      className="text-xs bg-[#191D24] hover:bg-[#252A33] text-slate-200 px-3 py-1.5 rounded-lg font-medium transition border border-[#252A33] cursor-pointer"
                    >
                      Voltar ao Formulário
                    </button>
                  </div>
                  <div className="bg-[#0D0F13] p-4 rounded-xl border border-[#252A33]">
                    <VideoBreaksEditor
                      content={editingMedia}
                      onRefresh={async () => {
                        const res = await fetch("/api/contents");
                        const contents = await res.json();
                        const updated = contents.find((c: any) => c.id === editingMedia.id);
                        if (updated) setEditingMedia(updated);
                      }}
                      onClose={() => setIsEditingBreaks(false)}
                    />
                  </div>
                </div>
              ) : (
                <form onSubmit={handleSaveMediaDetails} className="space-y-5">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="md:col-span-2">
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Título da Mídia
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={editingMediaForm.title}
                          onChange={(e) => setEditingMediaForm({ ...editingMediaForm, title: e.target.value })}
                          placeholder="Digite o título da mídia"
                          className="flex-1 bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none"
                          required
                        />
                        <button
                          type="button"
                          onClick={handleSearchTmdbForMedia}
                          disabled={searchingTmdb}
                          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium rounded-lg transition inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          {searchingTmdb ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                          <span>Buscar TMDB</span>
                        </button>
                      </div>

                      {tmdbSearchResults.length > 0 && (
                        <div className="mt-3 bg-[#0D0F13] border border-[#252A33] rounded-xl overflow-hidden max-h-60 overflow-y-auto divide-y divide-[#252A33]">
                          {tmdbSearchResults.map((result) => (
                            <div
                              key={result.id}
                              className="p-2.5 flex items-start justify-between gap-3 hover:bg-[#191D24] transition cursor-pointer"
                              onClick={() => handleSelectTmdbResult(result)}
                            >
                              <div className="flex-1 min-w-0">
                                <h6 className="text-xs font-semibold text-slate-100">{result.title}</h6>
                                <p className="text-[11px] font-mono text-slate-400">
                                  {result.year} · Nota {result.rating}/10
                                </p>
                              </div>
                              <span className="text-xs text-indigo-400 font-medium">Aplicar</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">Categoria / Tipo</label>
                      <select
                        value={editingMediaForm.type}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, type: e.target.value })}
                        className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none"
                      >
                        <option value="Filme">Filme</option>
                        <option value="Série">Série</option>
                        <option value="Anime">Anime</option>
                        <option value="Música">Música</option>
                        <option value="Programa">Programa</option>
                        <option value="Institucional">Institucional</option>
                      </select>
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Classificação Indicativa
                      </label>
                      <select
                        value={editingMediaForm.ratingTag}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, ratingTag: e.target.value })}
                        className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none"
                      >
                        <option value="">Livre para todos (L)</option>
                        <option value="10">10 Anos</option>
                        <option value="12">12 Anos</option>
                        <option value="14">14 Anos</option>
                        <option value="16">16 Anos</option>
                        <option value="18">18 Anos</option>
                      </select>
                    </div>

                    <div className="md:col-span-2">
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Caminho / URL de Vídeo
                      </label>
                      <input
                        type="text"
                        value={editingMediaForm.url}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, url: e.target.value })}
                        className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none font-mono"
                        required
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">Duração (Segundos)</label>
                      <input
                        type="number"
                        value={editingMediaForm.duration}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, duration: Number(e.target.value) })}
                        className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none font-mono tabular-nums"
                        required
                      />
                    </div>

                    <div>
                      <label className="block text-xs font-medium text-slate-300 mb-1.5">
                        Poster / Backdrop URL
                      </label>
                      <input
                        type="text"
                        value={editingMediaForm.backdropUrl}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, backdropUrl: e.target.value })}
                        placeholder="https://..."
                        className="w-full bg-[#0D0F13] border border-[#252A33] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  <div className="bg-[#0D0F13] p-4 rounded-xl border border-[#252A33] space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h5 className="text-xs font-semibold text-white flex items-center gap-1.5">
                          <Subtitles className="w-3.5 h-3.5 text-emerald-400" />
                          <span>Legendas (Músicas/Forçadas na Tela + CC no .m3u8)</span>
                        </h5>
                        <p className="text-[11px] text-slate-400 mt-0.5">
                          Forçadas/Músicas são gravadas na imagem; legendas CC são desativadas da tela e embutidas no .m3u8.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => void handleInspectMediaSubtitles()}
                        disabled={inspectingSubs}
                        className="px-3 py-1.5 rounded-lg bg-[#191D24] hover:bg-[#252A33] border border-[#252A33] text-slate-200 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        {inspectingSubs ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5 text-emerald-400" />}
                        <span>{inspectingSubs ? "Analisando..." : "Detectar Faixas"}</span>
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Modo nesta mídia</label>
                        <select
                          value={editingMediaForm.subtitleMode}
                          onChange={(e) =>
                            setEditingMediaForm({
                              ...editingMediaForm,
                              subtitleMode: e.target.value as any,
                            })
                          }
                          className="w-full bg-[#13161B] border border-[#252A33] focus:border-indigo-500 rounded-lg py-1.5 px-2.5 text-xs text-white focus:outline-none"
                        >
                          <option value="auto">Automático (padrão do canal)</option>
                          <option value="burn_forced">Queimar Forçadas/Músicas + CC no .m3u8</option>
                          <option value="burn_all">Queimar Tudo (exceto CC) + CC no .m3u8</option>
                          <option value="cc_only">Somente CC no .m3u8 (não queimar tela)</option>
                          <option value="off">Desativar legendas</option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Arquivo/URL Tela (.ass / .srt opcional)</label>
                        <input
                          type="text"
                          value={editingMediaForm.subtitleUrl}
                          onChange={(e) => setEditingMediaForm({ ...editingMediaForm, subtitleUrl: e.target.value })}
                          placeholder="/uploads/musica_forced.ass"
                          className="w-full bg-[#13161B] border border-[#252A33] focus:border-indigo-500 rounded-lg py-1.5 px-2.5 text-xs text-white font-mono focus:outline-none"
                        />
                      </div>

                      <div>
                        <label className="block text-[11px] text-slate-400 mb-1">Arquivo/URL CC (.srt / .vtt no .m3u8)</label>
                        <input
                          type="text"
                          value={editingMediaForm.subtitleCcUrl}
                          onChange={(e) => setEditingMediaForm({ ...editingMediaForm, subtitleCcUrl: e.target.value })}
                          placeholder="/uploads/filme.cc.srt"
                          className="w-full bg-[#13161B] border border-[#252A33] focus:border-indigo-500 rounded-lg py-1.5 px-2.5 text-xs text-white font-mono focus:outline-none"
                        />
                      </div>
                    </div>

                    {detectedSubTracks !== null && (
                      <div className="pt-2 border-t border-[#252A33]/70 space-y-1.5">
                        {detectedSubTracks.length === 0 ? (
                          <p className="text-[11px] text-slate-500">
                            Nenhuma faixa de legenda embutida ou arquivo .srt/.ass adjacente detectado nesta mídia.
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {detectedSubTracks.map((tr: any) => {
                              const isBurn = recommendedBurnId === tr.id;
                              const isCc = recommendedCcId === tr.id;
                              return (
                                <span
                                  key={tr.id}
                                  className={`px-2 py-1 rounded text-[11px] font-mono border ${
                                    isBurn
                                      ? "bg-emerald-500/10 border-emerald-500/40 text-emerald-300"
                                      : isCc
                                        ? "bg-indigo-500/10 border-indigo-500/40 text-indigo-300"
                                        : "bg-[#13161B] border-[#252A33] text-slate-400"
                                  }`}
                                >
                                  {tr.label}
                                  {isBurn ? " → Tela" : isCc ? " → .m3u8 CC" : ""}
                                </span>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="bg-[#0D0F13] p-4 rounded-xl border border-[#252A33] flex items-center justify-between">
                    <div>
                      <h5 className="text-xs font-semibold text-white flex items-center gap-1.5">
                        <Scissors className="w-3.5 h-3.5 text-indigo-400" />
                        <span>Intervalos Comerciais & Capítulos</span>
                      </h5>
                      <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                        {editingMedia.breaks ? editingMedia.breaks.length : 0} intervalo(s) configurado(s).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsEditingBreaks(true)}
                      className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-4 py-2 rounded-lg text-xs transition cursor-pointer"
                    >
                      Abrir Editor de Cortes
                    </button>
                  </div>

                  <div className="flex justify-end gap-2 pt-4 border-t border-[#252A33]">
                    <button
                      type="button"
                      onClick={() => setEditingMedia(null)}
                      className="hover:bg-[#191D24] text-slate-300 px-4 py-2 rounded-lg text-xs font-medium cursor-pointer"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={actionLoading}
                      className="bg-indigo-600 hover:bg-indigo-500 text-white font-medium px-5 py-2 rounded-lg text-xs transition cursor-pointer"
                    >
                      {actionLoading ? "Salvando..." : "Salvar Alterações"}
                    </button>
                  </div>
                </form>
              )}
            </div>
          </div>
        </div>
      )}

      {/* IN-APP TOAST FEEDBACK */}
      {toasts.length > 0 && (
        <div className="fixed bottom-12 right-4 z-[9990] flex flex-col gap-2 max-w-sm w-full pointer-events-none px-4 sm:px-0">
          {toasts.map((t) => {
            const Icon =
              t.type === "error" ? AlertCircle : t.type === "success" ? CheckCircle2 : Info;
            const iconColor =
              t.type === "error"
                ? "text-rose-400"
                : t.type === "success"
                  ? "text-emerald-400"
                  : "text-sky-400";
            return (
              <div
                key={t.id}
                className="pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 rounded-lg bg-[#13161B] border border-[#252A33] text-slate-100 shadow-xl"
              >
                <Icon className={`w-4 h-4 mt-0.5 shrink-0 ${iconColor}`} />
                <p className="text-xs leading-snug flex-1">{t.message}</p>
                <button
                  type="button"
                  onClick={() => setToasts((prev) => prev.filter((item) => item.id !== t.id))}
                  className="text-slate-500 hover:text-slate-200 cursor-pointer"
                  aria-label="Fechar notificação"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
