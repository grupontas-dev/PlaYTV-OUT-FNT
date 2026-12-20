import React, { useState, useEffect, useMemo } from "react";
import {
  Folder,
  FolderPlus,
  Video,
  File,
  ArrowLeft,
  Trash2,
  Edit,
  Check,
  X,
  Tv,
  Loader2,
  Sparkles,
  CheckSquare,
  Square,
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
  Tag,
  Film,
  AlertTriangle,
  FileText
} from "lucide-react";
import { PlayoutConfig, Series } from "../types.js";
import TmdbImporterModal from "./TmdbImporterModal.js";
import VideoBreaksEditor from "./VideoBreaksEditor.js";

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

export default function FileExplorer({ onRefresh, onLinkSeries, config, initialFolder }: FileExplorerProps) {
  // Navigation & current folder state
  const [currentPath, setCurrentPath] = useState<string>("/");
  const [relativePath, setRelativePath] = useState<string>("/");
  const [parentPath, setParentPath] = useState<string | null>(null);
  const [breadcrumbs, setBreadcrumbs] = useState<{ name: string; path: string }[]>([
    { name: "Raiz (/)", path: "/" }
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

  // View Mode: grid or list
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");

  // Filter & Search states
  const [searchTerm, setSearchTerm] = useState<string>("");
  const [searchRecursive, setSearchRecursive] = useState<boolean>(false);
  const [selectedCategory, setSelectedCategory] = useState<string>("ALL");
  const [showPendingDurationOnly, setShowPendingDurationOnly] = useState<boolean>(false);
  const [sortBy, setSortBy] = useState<string>("name-asc");

  // Selection states
  const [selectedPaths, setSelectedPaths] = useState<string[]>([]);
  const [dragOverPath, setDragOverPath] = useState<string | null>(null);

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
  const [showSeriesModal, setShowSeriesModal] = useState<boolean>(false);
  const [seriesTitle, setSeriesTitle] = useState<string>("");
  const [seriesMode, setSeriesMode] = useState<"shuffled" | "sequential">("sequential");
  const [seriesFolderPath, setSeriesFolderPath] = useState<string>("");

  const [actionLoading, setActionLoading] = useState<boolean>(false);
  const [uploadingFile, setUploadingFile] = useState<boolean>(false);
  const [syncingDebrid, setSyncingDebrid] = useState<boolean>(false);
  const [customPathInput, setCustomPathInput] = useState<string>("/");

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
    ratingTag: ""
  });

  // Load tree and current path on mount
  useEffect(() => {
    const saved = initialFolder || localStorage.getItem("splx_current_explorer_path") || "/";
    browseFolder(saved);
    fetchFolderTree();
  }, []);

  useEffect(() => {
    if (initialFolder) {
      browseFolder(initialFolder);
    }
  }, [initialFolder]);

  // Format seconds to human time
  const formatDuration = (secs?: number): string => {
    if (!secs || secs <= 0) return "00:00";
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = Math.floor(secs % 60);
    if (h > 0) {
      return `${h}h ${m.toString().padStart(2, "0")}m ${s.toString().padStart(2, "0")}s`;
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

  // Fetch full folder tree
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

  // Browse specific folder
  const browseFolder = async (folderPath: string) => {
    setLoading(true);
    setError(null);
    setSelectedPaths([]);

    try {
      const res = await fetch("/api/explorer/browse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderPath })
      });

      if (res.ok) {
        const data = await res.json();
        setCurrentPath(data.currentPath || "/");
        setRelativePath(data.relativePath || "/");
        setParentPath(data.parentPath || null);
        setBreadcrumbs(data.breadcrumbs || [{ name: "Raiz (/)", path: "/" }]);
        setSubfolders(data.subfolders || []);
        setFiles(data.files || []);
        setTotalMediaInFolder(data.totalMediaInFolder || 0);
        setTotalDurationInFolder(data.totalDurationInFolder || 0);
        setCustomPathInput(data.currentPath || "/");

        localStorage.setItem("splx_current_explorer_path", data.currentPath || "/");

        // Ensure ancestors of currentPath are expanded in the tree
        if (data.currentPath && data.currentPath !== "/") {
          const segs = data.currentPath.split("/").filter(Boolean);
          let acc = "";
          setExpandedNodes(prev => {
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
    } catch (err: any) {
      setError("Falha de conexão com o servidor ao carregar a pasta.");
    } finally {
      setLoading(false);
      fetchFolderTree();
    }
  };

  // Toggle tree node expansion
  const toggleNodeExpanded = (nodePath: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    setExpandedNodes(prev => {
      const next = new Set(prev);
      if (next.has(nodePath)) {
        next.delete(nodePath);
      } else {
        next.add(nodePath);
      }
      return next;
    });
  };

  // Create folder / subfolder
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
          folderName: newFolderName.trim()
        })
      });

      if (res.ok) {
        const data = await res.json();
        setShowCreateModal(false);
        setNewFolderName("");
        browseFolder(data.path || createParentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao criar pasta.");
      }
    } catch (err: any) {
      alert("Erro ao conectar com o servidor: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Rename folder or file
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
          newName: renameNewName.trim()
        })
      });

      if (res.ok) {
        setRenamingItem(null);
        setRenameNewName("");
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao renomear item.");
      }
    } catch (err: any) {
      alert("Erro ao renomear: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Delete item
  const handleDeleteItem = async (item: { name: string; path: string; isFolder?: boolean }) => {
    const msg = item.isFolder
      ? `Tem certeza que deseja apagar a pasta "${item.name}" e TODAS as suas subpastas e mídias internas?`
      : `Tem certeza que deseja apagar a mídia "${item.name}" da biblioteca?`;

    if (!confirm(msg)) return;

    setActionLoading(true);
    try {
      const res = await fetch("/api/explorer/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetPath: item.path })
      });

      if (res.ok) {
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao apagar item.");
      }
    } catch (err: any) {
      alert("Erro ao apagar: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Add folder or all items to active playlist
  const handleAddFolderToPlaylist = async (targetFolderPath = currentPath, recursive = false) => {
    setActionLoading(true);
    try {
      const res = await fetch("/api/explorer/add-folder-to-playlist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ folderPath: targetFolderPath, recursive })
      });

      const data = await res.json();
      if (res.ok && data.success) {
        alert(data.message || `${data.addedCount} mídias adicionadas com sucesso à grade de exibição!`);
        if (onRefresh) onRefresh();
      } else {
        alert(data.error || "Nenhuma mídia encontrada para adicionar à grade.");
      }
    } catch (e: any) {
      alert("Erro ao adicionar pasta à grade: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Move items modal & execute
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
          sourcePaths: movingTargets.map(t => t.path),
          targetDir: selectedDestinationPath
        })
      });

      const data = await res.json();
      if (res.ok && data.success) {
        setShowMoveModal(false);
        setSelectedPaths([]);
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
        if (data.errors && data.errors.length > 0) {
          alert(`Mover concluído com observações:\n` + data.errors.join("\n"));
        } else {
          alert(`${movingTargets.length} item(ns) movido(s) para "${selectedDestinationPath}" com sucesso!`);
        }
      } else {
        alert(data.error || "Erro ao mover itens.");
      }
    } catch (err: any) {
      alert("Erro ao mover: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Drag and drop into folder card or tree node
  const handleDropOnFolder = async (e: React.DragEvent, targetDir: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOverPath(null);

    try {
      const dataStr = e.dataTransfer.getData("application/json");
      if (!dataStr) return;
      const dragItem = JSON.parse(dataStr);
      if (!dragItem || !dragItem.path) return;
      if (dragItem.path === targetDir) return;

      setActionLoading(true);
      const res = await fetch("/api/explorer/bulk-move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sourcePaths: [dragItem.path],
          targetDir
        })
      });

      if (res.ok) {
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao mover item arrastado.");
      }
    } catch (err: any) {
      console.error(err);
    } finally {
      setActionLoading(false);
    }
  };

  // Selection handlers
  const handleToggleSelect = (pathStr: string) => {
    setSelectedPaths(prev =>
      prev.includes(pathStr) ? prev.filter(p => p !== pathStr) : [...prev, pathStr]
    );
  };

  const handleSelectAllInView = () => {
    const allPaths = [...filteredSubfolders.map(f => f.path), ...filteredFiles.map(f => f.id)];
    const isAllSelected = allPaths.length > 0 && allPaths.every(p => selectedPaths.includes(p));
    if (isAllSelected) {
      setSelectedPaths(prev => prev.filter(p => !allPaths.includes(p)));
    } else {
      setSelectedPaths(prev => Array.from(new Set([...prev, ...allPaths])));
    }
  };

  // Bulk operations
  const handleBulkDelete = async () => {
    if (selectedPaths.length === 0) return;
    if (!confirm(`Tem certeza que deseja apagar permanentemente os ${selectedPaths.length} itens selecionados?`)) return;

    setActionLoading(true);
    try {
      const res = await fetch("/api/explorer/bulk-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetPaths: selectedPaths })
      });

      if (res.ok) {
        setSelectedPaths([]);
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao excluir itens em lote.");
      }
    } catch (e: any) {
      alert("Erro ao excluir em lote: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleBulkChangeCategory = async (newType: string) => {
    const fileIds = selectedPaths.filter(p => !p.startsWith("/"));
    if (fileIds.length === 0) {
      alert("Nenhum arquivo de mídia selecionado.");
      return;
    }

    setActionLoading(true);
    try {
      const res = await fetch("/api/contents/bulk-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: fileIds, updates: { type: newType } })
      });

      if (res.ok) {
        alert(`Categoria atualizada para ${fileIds.length} mídias!`);
        setSelectedPaths([]);
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao alterar categoria.");
      }
    } catch (e: any) {
      alert("Erro de conexão: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleBulkDetectDuration = async () => {
    const fileIds = selectedPaths.filter(p => !p.startsWith("/"));
    const targets = fileIds.length > 0 ? fileIds : files.map(f => f.id);

    if (targets.length === 0) {
      alert("Nenhum arquivo de vídeo disponível para sondar.");
      return;
    }

    setActionLoading(true);
    let updatedCount = 0;
    try {
      for (const id of targets) {
        const res = await fetch("/api/contents/bulk-detect-duration", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: [id] })
        });
        if (res.ok) {
          const result = await res.json();
          updatedCount += result.updatedCount || 0;
        }
      }
      alert(`Varredura concluída! Duração verificada para ${updatedCount} de ${targets.length} mídias.`);
      browseFolder(currentPath);
      if (onRefresh) onRefresh();
    } catch (e: any) {
      alert("Erro ao sondar duração: " + e.message);
    } finally {
      setActionLoading(false);
    }
  };

  // Real-Debrid sync (uses URL saved in Configurações)
  const handleSyncDebrid = async () => {
    setSyncingDebrid(true);
    setActionLoading(true);
    try {
      const configuredUrl = config?.debridSyncUrl?.trim();
      const res = await fetch("/api/real-debrid/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(configuredUrl ? { url: configuredUrl } : {})
      });
      const data = await res.json();
      if (res.ok) {
        alert("Sincronização com o Real-Debrid concluída com sucesso!");
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        alert(data.error || "Erro na sincronização Real-Debrid.");
      }
    } catch (err: any) {
      alert("Erro ao conectar: " + err.message);
    } finally {
      setSyncingDebrid(false);
      setActionLoading(false);
    }
  };

  // Manual link submission
  const handleAddManualLink = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) {
      setManualError("O título é obrigatório.");
      return;
    }
    if (!manualUrl.trim()) {
      setManualError("A URL ou Link do vídeo é obrigatória.");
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
      setManualError("Insira uma duração válida em formato MM:SS ou em segundos (ex: 10:00 ou 600).");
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
          folderPath: currentPath || "/"
        })
      });

      if (res.ok) {
        setShowManualModal(false);
        setManualTitle("");
        setManualUrl("");
        setManualType("Filme");
        setManualDurationInput("10:00");
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json().catch(() => ({ error: "Erro ao registrar link" }));
        setManualError(err.error || "Não foi possível registrar o link virtual.");
      }
    } catch (err: any) {
      setManualError("Erro ao conectar com o servidor: " + err.message);
    } finally {
      setAddingManualLink(false);
    }
  };

  // Upload file
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploadingFile(true);
    const formData = new FormData();
    formData.append("mediaFile", file);

    try {
      const res = await fetch("/api/media/upload", {
        method: "POST",
        body: formData
      });

      if (res.ok) {
        const data = await res.json();
        const displayTitle = file.name.split(".").slice(0, -1).join(".");

        const cRes = await fetch("/api/contents", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: displayTitle,
            type: "Filme",
            url: data.url,
            duration: 1800,
            folderPath: currentPath || "/"
          })
        });

        if (cRes.ok) {
          browseFolder(currentPath);
          if (onRefresh) onRefresh();
        } else {
          alert("Falha ao registrar mídia na biblioteca virtual.");
        }
      } else {
        alert("Erro no upload do arquivo.");
      }
    } catch (err: any) {
      alert("Erro de conexão no upload: " + err.message);
    } finally {
      setUploadingFile(false);
      e.target.value = "";
    }
  };

  // Series creation
  const handleCreateSeriesDirectly = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!seriesTitle.trim()) return;

    setActionLoading(true);
    try {
      const res = await fetch("/api/series", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: seriesTitle.trim(),
          mode: seriesMode,
          folderPath: seriesFolderPath
        })
      });

      if (res.ok) {
        const createdSeries = await res.json();
        alert(`Série "${createdSeries.title}" criada e vinculada a esta pasta com sucesso!`);
        setShowSeriesModal(false);
        await fetch(`/api/series/${createdSeries.id}/scan`, { method: "POST" });
        if (onRefresh) onRefresh();
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao identificar série.");
      }
    } catch (err) {
      alert("Erro ao comunicar com o gerenciador de séries.");
    } finally {
      setActionLoading(false);
    }
  };

  // Start editing media metadata
  const handleStartEditMedia = async (item: ExplorerItem) => {
    setActionLoading(true);
    try {
      const res = await fetch(`/api/contents`);
      const contents = await res.json();
      const content = contents.find((c: any) => c.id === item.id || c.id === item.path);

      if (content) {
        setEditingMedia(content);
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
          ratingTag: content.ratingTag || ""
        });
        setIsEditingBreaks(false);
        setTimeout(() => {
          const el = document.getElementById("editing-media-section");
          if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
        }, 150);
      } else {
        alert("Não foi possível encontrar este arquivo na base de mídias.");
      }
    } catch (err: any) {
      alert("Erro ao buscar detalhes da mídia: " + err.message);
    } finally {
      setActionLoading(false);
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
        ratingTag: editingMediaForm.ratingTag
      };

      const res = await fetch(`/api/contents/${editingMedia.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });

      if (res.ok) {
        setEditingMedia(null);
        browseFolder(currentPath);
        if (onRefresh) onRefresh();
        alert("Propriedades da mídia salvas com sucesso!");
      } else {
        const err = await res.json();
        alert(err.error || "Erro ao salvar alterações na mídia.");
      }
    } catch (err: any) {
      alert("Erro ao salvar alterações: " + err.message);
    } finally {
      setActionLoading(false);
    }
  };

  const handleSearchTmdbForMedia = async () => {
    let query = editingMediaForm.title.trim();
    if (!query) {
      alert("Por favor, digite um título para pesquisar.");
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
          alert("Nenhum resultado encontrado no TMDB para: " + query);
        }
      } else {
        alert(data.error || "Erro ao buscar no TMDB.");
      }
    } catch (err: any) {
      alert("Erro de conexão com o TMDB: " + err.message);
    } finally {
      setSearchingTmdb(false);
    }
  };

  const handleSelectTmdbResult = (item: any) => {
    setEditingMediaForm(prev => ({
      ...prev,
      title: item.title,
      type: item.isTv ? "Série" : "Filme",
      backdropUrl: item.backdrop || item.poster || prev.backdropUrl,
      description: item.overview || prev.description
    }));
    setTmdbSearchResults([]);
  };

  // Filtering & Sorting of Subfolders and Files in Memory
  const filteredSubfolders = useMemo(() => {
    return subfolders
      .filter(f => f.name.toLowerCase().includes(searchTerm.toLowerCase()))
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
      list = list.filter(f => f.durationNeedsAttention);
    }

    if (selectedCategory !== "ALL") {
      list = list.filter(f => f.type === selectedCategory);
    }

    if (searchTerm.trim()) {
      const q = searchTerm.toLowerCase();
      list = list.filter(f => f.name.toLowerCase().includes(q) || (f.originalFilename && f.originalFilename.toLowerCase().includes(q)));
    }

    return list.sort((a, b) => {
      if (sortBy === "name-desc") return b.name.localeCompare(a.name, undefined, { numeric: true });
      if (sortBy === "duration-desc") return (b.duration || 0) - (a.duration || 0);
      if (sortBy === "duration-asc") return (a.duration || 0) - (b.duration || 0);
      if (sortBy === "date-desc") return (b.createdAt || 0) - (a.createdAt || 0);
      return a.name.localeCompare(b.name, undefined, { numeric: true });
    });
  }, [files, showPendingDurationOnly, selectedCategory, searchTerm, sortBy]);

  // Recursive Tree Node Renderer for the Left Sidebar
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
          style={{ paddingLeft: `${depth * 14 + 6}px` }}
          className={`group flex items-center justify-between py-1.5 pr-2 rounded-lg text-xs font-mono font-medium transition cursor-pointer border ${
            isActive
              ? "bg-indigo-600/20 text-indigo-300 border-indigo-500/40 font-bold"
              : isOver
              ? "bg-indigo-950 border-dashed border-indigo-500 text-white"
              : "hover:bg-slate-900 text-slate-400 hover:text-slate-200 border-transparent"
          }`}
        >
          <div className="flex items-center space-x-1.5 truncate min-w-0 flex-1 mr-1">
            {hasChildren ? (
              <button
                type="button"
                onClick={(e) => toggleNodeExpanded(node.path, e)}
                className="p-0.5 hover:text-white rounded text-slate-500 transition"
              >
                {isExpanded ? (
                  <ChevronDown className="w-3.5 h-3.5" />
                ) : (
                  <ChevronRight className="w-3.5 h-3.5" />
                )}
              </button>
            ) : (
              <span className="w-4 inline-block" />
            )}

            <Folder
              className={`w-3.5 h-3.5 shrink-0 ${
                isActive ? "text-indigo-400 fill-indigo-400/20" : "text-amber-500/80 fill-amber-500/10"
              }`}
            />
            <span className="truncate">{node.name}</span>
          </div>

          <div className="flex items-center space-x-1 shrink-0">
            {node.itemsCount > 0 && (
              <span className="text-[9px] bg-slate-900 border border-slate-800 text-slate-400 px-1.5 py-0.2 rounded-full font-bold">
                {node.itemsCount}
              </span>
            )}

            {/* Quick Actions on Hover */}
            <div className="opacity-0 group-hover:opacity-100 flex items-center space-x-0.5 transition">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleOpenCreateModal(node.path);
                }}
                title="Criar Subpasta aqui"
                className="p-1 hover:bg-slate-800 text-slate-400 hover:text-indigo-300 rounded"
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
                    title="Renomear Pasta"
                    className="p-1 hover:bg-slate-800 text-slate-400 hover:text-white rounded"
                  >
                    <Edit className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteItem({ name: node.name, path: node.path, isFolder: true });
                    }}
                    title="Excluir Pasta"
                    className="p-1 hover:bg-rose-950 text-slate-500 hover:text-rose-400 rounded"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {hasChildren && isExpanded && (
          <div className="flex flex-col mt-0.5 border-l border-slate-800/80 ml-3">
            {node.children.map(child => renderTreeItem(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  // Recursive Tree Picker Renderer for the Move Modal
  const renderTreePicker = (node: TreeNode, depth = 0) => {
    const isSelected = selectedDestinationPath === node.path;
    const hasChildren = node.children && node.children.length > 0;

    return (
      <div key={node.path}>
        <div
          onClick={() => setSelectedDestinationPath(node.path)}
          style={{ paddingLeft: `${depth * 16 + 10}px` }}
          className={`flex items-center justify-between py-2 pr-3 rounded-lg text-xs font-mono transition cursor-pointer border ${
            isSelected
              ? "bg-indigo-600 text-white font-bold border-indigo-500 shadow-md"
              : "hover:bg-slate-900 text-slate-300 border-transparent"
          }`}
        >
          <div className="flex items-center space-x-2 truncate">
            <Folder className={`w-4 h-4 shrink-0 ${isSelected ? "text-white fill-white/20" : "text-amber-400"}`} />
            <span className="truncate">{node.name}</span>
          </div>
          <span className={`text-[10px] font-bold ${isSelected ? "text-indigo-200" : "text-slate-500"}`}>
            {node.totalItemsCount} mídias
          </span>
        </div>
        {hasChildren && (
          <div className="flex flex-col space-y-0.5 mt-0.5 border-l border-slate-800 ml-4">
            {node.children.map(child => renderTreePicker(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="bg-[#111111] border border-[#222222] rounded-2xl p-6 shadow-2xl relative overflow-hidden flex flex-col space-y-5" id="file-explorer-container">
      {/* Background ambient glow */}
      <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-600/5 blur-3xl pointer-events-none rounded-full" />

      {/* TOP HEADER: TITLE & CORE ACTIONS */}
      <div className="flex flex-col xl:flex-row xl:items-center justify-between gap-4 border-b border-[#222222] pb-5">
        <div className="flex items-center space-x-3">
          <div className="w-10 h-10 rounded-xl bg-indigo-600/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shadow-inner">
            <FolderTree className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-black text-white flex items-center gap-2 font-mono tracking-wide">
              <span>EXPLORADOR DE ARQUIVOS & SUBPASTAS</span>
              <span className="text-[9px] bg-indigo-950 border border-indigo-800 text-indigo-300 px-2 py-0.5 rounded uppercase font-bold">
                Avançado
              </span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              Gerencie diretórios hierárquicos, subpastas infinitas, mídias em nuvem e arquivos de disco.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => handleOpenCreateModal(currentPath)}
            className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-3.5 py-2 rounded-lg text-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer shadow-md shadow-indigo-950/30"
            title="Criar uma nova subpasta dentro da pasta atual"
          >
            <FolderPlus className="w-4 h-4" />
            <span>Nova Subpasta</span>
          </button>

          <button
            onClick={() => handleAddFolderToPlaylist(currentPath, false)}
            className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3.5 py-2 rounded-lg text-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer shadow-md shadow-emerald-950/30"
            title="Adiciona todas as mídias desta pasta diretamente à grade do playout"
          >
            <Film className="w-4 h-4" />
            <span>Adicionar Pasta à Grade</span>
          </button>

          <button
            onClick={() => setShowManualModal(true)}
            className="bg-sky-600 hover:bg-sky-500 text-white font-bold px-3.5 py-2 rounded-lg text-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer shadow-md shadow-sky-950/30"
            title="Adicionar arquivo de vídeo pelo link externo ou caminho local sem ocupar espaço extra"
          >
            <LinkIcon className="w-4 h-4" />
            <span>Vincular Vídeo / Link</span>
          </button>

          <label className="bg-[#1A1A1A] hover:bg-[#222222] text-slate-300 hover:text-white border border-[#333333] font-bold px-3.5 py-2 rounded-lg text-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer">
            {uploadingFile ? <Loader2 className="w-4 h-4 animate-spin text-indigo-400" /> : <Plus className="w-4 h-4" />}
            <span>{uploadingFile ? "Enviando..." : "Upload Vídeo"}</span>
            <input type="file" accept="video/*" className="hidden" onChange={handleFileUpload} disabled={uploadingFile} />
          </label>

          <button
            onClick={() => setShowTmdbModal(true)}
            className="bg-amber-600 hover:bg-amber-500 text-white font-bold px-3.5 py-2 rounded-lg text-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer shadow-md shadow-amber-950/30"
          >
            <Sparkles className="w-4 h-4" />
            <span>TMDB / Debrid</span>
          </button>

          <button
            onClick={handleSyncDebrid}
            disabled={syncingDebrid}
            className="bg-[#1A1A1A] hover:bg-[#222222] text-slate-300 border border-[#333333] font-bold px-3 py-2 rounded-lg text-xs flex items-center gap-1.5 transition active:scale-95 cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingDebrid ? "animate-spin text-indigo-400" : ""}`} />
            <span>{syncingDebrid ? "Sincronizando..." : "Sync Debrid"}</span>
          </button>
        </div>
      </div>

      {/* BREADCRUMB NAVIGATION & PATH TOOLBAR */}
      <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl p-3 flex flex-col md:flex-row md:items-center justify-between gap-3 shadow-inner">
        {/* Breadcrumb Trail */}
        <div className="flex items-center space-x-1.5 overflow-x-auto custom-scrollbar py-0.5 text-xs font-mono">
          {parentPath && (
            <button
              onClick={() => browseFolder(parentPath)}
              title="Subir um nível (Pasta Pai)"
              className="p-1.5 rounded-lg bg-[#1A1A1A] hover:bg-[#222222] text-slate-300 hover:text-white border border-[#333333] transition mr-1"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
          )}

          {breadcrumbs.map((crumb, idx) => {
            const isLast = idx === breadcrumbs.length - 1;
            return (
              <React.Fragment key={crumb.path}>
                {idx > 0 && <span className="text-slate-600 select-none">/</span>}
                <button
                  onClick={() => browseFolder(crumb.path)}
                  className={`px-2.5 py-1 rounded-md transition font-semibold truncate max-w-[200px] cursor-pointer ${
                    isLast
                      ? "bg-indigo-600/30 text-indigo-300 border border-indigo-500/40"
                      : "hover:bg-slate-800 text-slate-400 hover:text-slate-100"
                  }`}
                >
                  {crumb.name}
                </button>
              </React.Fragment>
            );
          })}

          <button
            onClick={() => {
              navigator.clipboard.writeText(currentPath);
              alert("Caminho copiado: " + currentPath);
            }}
            title="Copiar caminho da pasta"
            className="p-1 rounded hover:bg-slate-800 text-slate-500 hover:text-slate-300 ml-1"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Folder Stats & Path Input Bar */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center space-x-2 text-[11px] font-mono text-slate-400 bg-[#141414] px-3 py-1.5 rounded-lg border border-[#222222]">
            <span className="text-amber-400 font-bold">{subfolders.length} subpastas</span>
            <span>•</span>
            <span className="text-indigo-400 font-bold">{totalMediaInFolder} mídias</span>
            <span>•</span>
            <span className="text-emerald-400 font-bold">{formatDuration(totalDurationInFolder)}</span>
          </div>

          <div className="flex items-center space-x-1">
            <button
              onClick={() => setViewMode("grid")}
              className={`p-1.5 rounded-lg border transition ${
                viewMode === "grid"
                  ? "bg-indigo-600 text-white border-indigo-500"
                  : "bg-[#1A1A1A] text-slate-400 border-[#333333] hover:text-white"
              }`}
              title="Visualização em Grade de Cards"
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              onClick={() => setViewMode("list")}
              className={`p-1.5 rounded-lg border transition ${
                viewMode === "list"
                  ? "bg-indigo-600 text-white border-indigo-500"
                  : "bg-[#1A1A1A] text-slate-400 border-[#333333] hover:text-white"
              }`}
              title="Visualização em Tabela / Lista"
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {/* FILTER & SEARCH TOOLBAR */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
        <div className="md:col-span-5 relative">
          <Search className="w-4 h-4 text-slate-500 absolute left-3 top-2.5 pointer-events-none" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Filtrar por nome de pasta ou título de mídia..."
            className="w-full bg-[#0A0A0A] border border-[#222222] focus:border-indigo-500 rounded-lg py-2 pl-9 pr-8 text-xs text-slate-200 placeholder-slate-600 focus:outline-none font-mono"
          />
          {searchTerm && (
            <button
              onClick={() => setSearchTerm("")}
              className="absolute right-2.5 top-2.5 text-slate-500 hover:text-slate-300 text-xs"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="md:col-span-3 flex items-center space-x-1 overflow-x-auto custom-scrollbar">
          {["ALL", "Filme", "Série", "Anime", "Música"].map(cat => (
            <button
              key={cat}
              onClick={() => setSelectedCategory(cat)}
              className={`px-2.5 py-1.5 rounded-lg text-[10px] font-mono font-bold uppercase transition whitespace-nowrap border ${
                selectedCategory === cat
                  ? "bg-indigo-600 text-white border-indigo-500"
                  : "bg-[#0A0A0A] text-slate-400 border-[#222222] hover:text-slate-200"
              }`}
            >
              {cat === "ALL" ? "Todas" : cat}
            </button>
          ))}
        </div>

        <div className="md:col-span-4 flex items-center justify-end space-x-2">
          <button
            onClick={() => setShowPendingDurationOnly(!showPendingDurationOnly)}
            className={`px-2.5 py-1.5 rounded-lg text-[10px] font-mono font-bold transition flex items-center space-x-1.5 border ${
              showPendingDurationOnly
                ? "bg-amber-950 text-amber-300 border-amber-800"
                : "bg-[#0A0A0A] text-slate-400 border-[#222222] hover:text-slate-200"
            }`}
          >
            <AlertTriangle className="w-3 h-3 text-amber-400" />
            <span>Pendentes ({files.filter(f => f.durationNeedsAttention).length})</span>
          </button>

          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value)}
            className="bg-[#0A0A0A] border border-[#222222] text-slate-300 text-[11px] font-mono rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-indigo-500"
          >
            <option value="name-asc">Nome (A - Z)</option>
            <option value="name-desc">Nome (Z - A)</option>
            <option value="duration-desc">Maior Duração</option>
            <option value="duration-asc">Menor Duração</option>
            <option value="date-desc">Mais Recentes</option>
          </select>
        </div>
      </div>

      {/* ERROR NOTICE */}
      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs font-mono flex items-center space-x-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* MAIN TWO-PANEL LAYOUT */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 min-h-[500px]">
        {/* LEFT COLUMN: FOLDER TREE SIDEBAR */}
        <div className="lg:col-span-3 bg-[#0A0A0A] border border-[#222222] rounded-2xl p-4 flex flex-col space-y-4 shadow-inner">
          <div className="flex items-center justify-between border-b border-[#222222] pb-2.5">
            <span className="text-[10px] font-mono font-bold tracking-widest text-slate-400 uppercase flex items-center gap-1.5">
              <FolderTree className="w-3.5 h-3.5 text-indigo-400" />
              <span>Árvore de Pastas</span>
            </span>
            <button
              onClick={() => handleOpenCreateModal("/")}
              title="Criar Pasta na Raiz"
              className="p-1 hover:bg-slate-800 rounded text-slate-400 hover:text-indigo-400 transition"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto custom-scrollbar max-h-[600px] pr-1 space-y-0.5">
            {folderTree ? (
              renderTreeItem(folderTree)
            ) : (
              <div className="py-8 text-center text-xs text-slate-500 font-mono">
                Carregando estrutura...
              </div>
            )}
          </div>

          <div className="border-t border-[#222222] pt-3 space-y-2">
            <button
              onClick={() => handleOpenCreateModal(currentPath)}
              className="w-full bg-indigo-600/15 hover:bg-indigo-600/25 text-indigo-300 border border-indigo-800/40 py-2 rounded-xl text-xs font-bold font-mono transition flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <FolderPlus className="w-3.5 h-3.5 text-indigo-400" />
              <span>+ Subpasta Nesta Pasta</span>
            </button>
          </div>
        </div>

        {/* RIGHT COLUMN: CURRENT FOLDER CONTENT */}
        <div className="lg:col-span-9 flex flex-col space-y-5">
          {/* BULK ACTION BAR WHEN ITEMS ARE SELECTED */}
          {selectedPaths.length > 0 && (
            <div className="bg-indigo-950/90 border border-indigo-800/80 px-4 py-3 rounded-xl flex flex-wrap items-center justify-between gap-3 animate-in slide-in-from-top-2">
              <div className="flex items-center space-x-2 text-indigo-200">
                <CheckSquare className="w-4 h-4 text-indigo-400" />
                <span className="text-xs font-mono font-bold">
                  {selectedPaths.length} item(ns) selecionado(s)
                </span>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={() => {
                    const targets = selectedPaths.map(p => {
                      const sf = subfolders.find(s => s.path === p);
                      const fl = files.find(f => f.id === p);
                      return { path: p, name: sf ? sf.name : fl ? fl.name : p };
                    });
                    handleOpenMoveModal(targets);
                  }}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 transition"
                >
                  <Move className="w-3.5 h-3.5" />
                  <span>Mover para...</span>
                </button>

                <button
                  onClick={handleBulkDetectDuration}
                  className="bg-sky-950 hover:bg-sky-900 border border-sky-800 text-sky-200 font-bold px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 transition"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Sondar Duração</span>
                </button>

                <button
                  onClick={handleBulkDelete}
                  className="bg-rose-950 hover:bg-rose-900 border border-rose-800 text-rose-200 font-bold px-3 py-1.5 rounded-lg text-xs flex items-center gap-1 transition"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Excluir</span>
                </button>

                <button
                  onClick={() => setSelectedPaths([])}
                  className="bg-[#1A1A1A] hover:bg-[#222222] text-slate-400 hover:text-white px-2.5 py-1.5 rounded-lg text-xs font-bold transition"
                >
                  Cancelar
                </button>
              </div>
            </div>
          )}

          {/* SUBFOLDERS SECTION */}
          <div>
            <div className="flex items-center justify-between border-b border-[#222222] pb-2 mb-3">
              <div className="flex items-center space-x-2">
                <Folder className="w-4 h-4 text-amber-500" />
                <span className="text-xs font-mono font-bold tracking-wider text-slate-300 uppercase">
                  Subpastas ({filteredSubfolders.length})
                </span>
              </div>
              <button
                onClick={() => handleOpenCreateModal(currentPath)}
                className="text-xs font-mono text-indigo-400 hover:text-indigo-300 flex items-center space-x-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>Nova Subpasta</span>
              </button>
            </div>

            {filteredSubfolders.length === 0 ? (
              <div className="p-4 rounded-xl border border-dashed border-[#222222] text-center text-xs text-slate-500 font-mono">
                Nenhuma subpasta neste diretório. Clique em "+ Nova Subpasta" para criar.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
                {filteredSubfolders.map(subfolder => {
                  const isSelected = selectedPaths.includes(subfolder.path);
                  const isDragOver = dragOverPath === subfolder.path;

                  return (
                    <div
                      key={subfolder.path}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("application/json", JSON.stringify({
                          path: subfolder.path,
                          name: subfolder.name,
                          type: "folder"
                        }));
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
                          ? "bg-indigo-950 border-dashed border-indigo-500 scale-[1.02]"
                          : isSelected
                          ? "bg-indigo-950/40 border-indigo-500/60"
                          : "bg-[#0A0A0A] hover:bg-[#141414] border-[#222222] hover:border-slate-700"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div
                          onClick={() => browseFolder(subfolder.path)}
                          className="flex items-center space-x-2.5 flex-1 min-w-0 cursor-pointer"
                        >
                          <Folder className="w-8 h-8 text-amber-500 fill-amber-500/20 shrink-0 group-hover:scale-105 transition" />
                          <div className="min-w-0 flex-1">
                            <h4 className="text-xs font-bold text-slate-200 group-hover:text-amber-400 truncate transition">
                              {subfolder.name}
                            </h4>
                            <p className="text-[10px] text-slate-500 font-mono mt-0.5">
                              {subfolder.itemsCount} mídias • {subfolder.subfoldersCount} subpastas
                            </p>
                          </div>
                        </div>

                        <button
                          onClick={() => handleToggleSelect(subfolder.path)}
                          className="text-slate-600 hover:text-indigo-400 p-1"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-indigo-400" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      {/* Folder Card Footer: Duration & Quick Actions */}
                      <div className="mt-3 pt-2.5 border-t border-[#1F1F1F] flex items-center justify-between text-[10px] font-mono">
                        <span className="text-slate-500">
                          {subfolder.totalDuration > 0 ? formatShortDuration(subfolder.totalDuration) : "Vazia"}
                        </span>

                        <div className="flex items-center space-x-1 opacity-0 group-hover:opacity-100 transition">
                          <button
                            onClick={() => handleOpenCreateModal(subfolder.path)}
                            title="Criar Subpasta dentro desta"
                            className="p-1 hover:bg-[#222222] text-slate-400 hover:text-indigo-300 rounded"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleAddFolderToPlaylist(subfolder.path, true)}
                            title="Adicionar todo conteúdo desta pasta à Grade"
                            className="p-1 hover:bg-[#222222] text-slate-400 hover:text-emerald-400 rounded"
                          >
                            <Film className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleOpenMoveModal([{ path: subfolder.path, name: subfolder.name }])}
                            title="Mover Pasta"
                            className="p-1 hover:bg-[#222222] text-slate-400 hover:text-indigo-400 rounded"
                          >
                            <Move className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => {
                              setRenamingItem({ name: subfolder.name, path: subfolder.path });
                              setRenameNewName(subfolder.name);
                            }}
                            title="Renomear Pasta"
                            className="p-1 hover:bg-[#222222] text-slate-400 hover:text-white rounded"
                          >
                            <Edit className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => handleDeleteItem({ name: subfolder.name, path: subfolder.path, isFolder: true })}
                            title="Excluir Pasta e Subpastas"
                            className="p-1 hover:bg-rose-950 text-slate-500 hover:text-rose-400 rounded"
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

          {/* FILES & MEDIA SECTION */}
          <div>
            <div className="flex items-center justify-between border-b border-[#222222] pb-2 mb-3">
              <div className="flex items-center space-x-2">
                <Video className="w-4 h-4 text-indigo-400" />
                <span className="text-xs font-mono font-bold tracking-wider text-slate-300 uppercase">
                  Mídias e Vídeos ({filteredFiles.length})
                </span>
                {filteredFiles.length > 0 && (
                  <button
                    onClick={handleSelectAllInView}
                    className="text-[10px] text-indigo-400 hover:underline font-mono ml-2"
                  >
                    Selecionar Todos
                  </button>
                )}
              </div>

              <div className="flex items-center space-x-2">
                <button
                  onClick={() => handleBulkDetectDuration()}
                  disabled={actionLoading || files.length === 0}
                  className="text-xs font-mono text-indigo-400 hover:text-indigo-300 flex items-center space-x-1"
                  title="Sondar duração de todas as mídias desta pasta com FFprobe"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>Sondar Duração (FFprobe)</span>
                </button>
              </div>
            </div>

            {loading ? (
              <div className="py-16 text-center text-slate-500 font-mono text-xs flex flex-col items-center justify-center gap-2">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
                <span>Carregando mídias...</span>
              </div>
            ) : filteredFiles.length === 0 ? (
              <div className="p-8 rounded-xl border border-dashed border-[#222222] text-center text-xs text-slate-500 font-mono flex flex-col items-center justify-center gap-2">
                <Video className="w-8 h-8 text-slate-700" />
                <span>Nenhum arquivo de vídeo encontrado nesta pasta.</span>
                <span className="text-[10px] text-slate-600">
                  Clique em "Vincular Vídeo / Link" ou arraste arquivos para esta pasta.
                </span>
              </div>
            ) : viewMode === "grid" ? (
              /* GRID VIEW */
              <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 gap-4">
                {filteredFiles.map(file => {
                  const isSelected = selectedPaths.includes(file.id);

                  return (
                    <div
                      key={file.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("application/json", JSON.stringify({
                          path: file.id,
                          name: file.name,
                          type: "file"
                        }));
                      }}
                      className={`group rounded-xl border overflow-hidden flex flex-col justify-between transition ${
                        isSelected
                          ? "bg-indigo-950/40 border-indigo-500/80 shadow-lg"
                          : "bg-[#0A0A0A] hover:bg-[#141414] border-[#222222] hover:border-slate-700"
                      }`}
                    >
                      {/* Media Card Thumbnail / Banner */}
                      <div className="relative aspect-video bg-black/60 overflow-hidden flex items-center justify-center border-b border-[#222222]">
                        {file.backdropUrl || file.posterUrl ? (
                          <img
                            src={file.backdropUrl || file.posterUrl}
                            alt={file.name}
                            className="w-full h-full object-cover group-hover:scale-105 transition duration-300"
                            referrerPolicy="no-referrer"
                          />
                        ) : (
                          <div className="flex flex-col items-center justify-center text-slate-700 space-y-1">
                            <Video className="w-8 h-8" />
                            <span className="text-[9px] font-mono uppercase">{file.ext || ".mp4"}</span>
                          </div>
                        )}

                        {/* Top Badges */}
                        <div className="absolute top-2 left-2 flex items-center space-x-1">
                          <span className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-black/80 text-white backdrop-blur-sm border border-white/10 uppercase">
                            {file.type || "Filme"}
                          </span>
                          {file.ratingTag && (
                            <span className="text-[9px] font-mono font-black px-1.5 py-0.5 rounded bg-amber-500 text-black">
                              {file.ratingTag}
                            </span>
                          )}
                          {file.metadataJsonPath && (
                            <a
                              href={file.metadataJsonPath}
                              target="_blank"
                              rel="noopener noreferrer"
                              title="Metadados .JSON TMDB vinculados (Clique para abrir/baixar)"
                              onClick={(e) => e.stopPropagation()}
                              className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-indigo-600/90 hover:bg-indigo-500 text-white flex items-center gap-0.5 shadow"
                            >
                              <FileText className="w-2.5 h-2.5" />
                              <span>.JSON</span>
                            </a>
                          )}
                        </div>

                        {/* Selection Checkbox */}
                        <button
                          onClick={() => handleToggleSelect(file.id)}
                          className="absolute top-2 right-2 p-1 rounded bg-black/60 backdrop-blur-sm text-slate-300 hover:text-indigo-400"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-indigo-400" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>

                        {/* Duration Pill */}
                        <div className="absolute bottom-2 right-2 bg-black/80 backdrop-blur-sm px-2 py-0.5 rounded text-[10px] font-mono text-slate-200 border border-white/10 flex items-center space-x-1">
                          <Clock className="w-3 h-3 text-slate-400" />
                          <span>{formatShortDuration(file.duration)}</span>
                          {file.durationNeedsAttention && (
                            <span title="Duração precisa de verificação" className="text-amber-400 font-bold ml-1">
                              ⚠️
                            </span>
                          )}
                        </div>

                        {/* Quick Play Hover Overlay */}
                        <div
                          onClick={() => setPreviewMedia(file)}
                          className="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 transition flex items-center justify-center cursor-pointer"
                        >
                          <div className="w-10 h-10 rounded-full bg-indigo-600 text-white flex items-center justify-center shadow-lg transform group-hover:scale-110 transition">
                            <Play className="w-5 h-5 ml-0.5" />
                          </div>
                        </div>
                      </div>

                      {/* Content Info */}
                      <div className="p-3 flex flex-col justify-between flex-1">
                        <div>
                          <h4 className="text-xs font-bold text-slate-200 truncate group-hover:text-indigo-300 transition" title={file.name}>
                            {file.name}
                          </h4>
                          {file.description && (
                            <p className="text-[10px] text-slate-500 line-clamp-2 mt-1 leading-relaxed">
                              {file.description}
                            </p>
                          )}
                        </div>

                        {/* Card Action Buttons */}
                        <div className="mt-3 pt-2.5 border-t border-[#1F1F1F] flex items-center justify-between">
                          <span className="text-[9px] font-mono text-slate-500 truncate max-w-[90px]">
                            {file.ext || ".mp4"}
                          </span>

                          <div className="flex items-center space-x-1">
                            <button
                              onClick={() => handleStartEditMedia(file)}
                              title="Editar Metadados & Cortes"
                              className="p-1 hover:bg-[#222222] text-slate-400 hover:text-white rounded"
                            >
                              <Edit className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleOpenMoveModal([{ path: file.id, name: file.name }])}
                              title="Mover Arquivo"
                              className="p-1 hover:bg-[#222222] text-slate-400 hover:text-indigo-400 rounded"
                            >
                              <Move className="w-3.5 h-3.5" />
                            </button>
                            <button
                              onClick={() => handleDeleteItem({ name: file.name, path: file.id, isFolder: false })}
                              title="Excluir Mídia"
                              className="p-1 hover:bg-rose-950 text-slate-500 hover:text-rose-400 rounded"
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
              /* LIST / TABLE VIEW */
              <div className="bg-[#0A0A0A] border border-[#222222] rounded-xl overflow-hidden divide-y divide-[#1A1A1A]">
                <div className="grid grid-cols-12 px-4 py-2.5 bg-[#141414] text-[10px] font-mono text-slate-400 uppercase font-bold">
                  <div className="col-span-1 flex items-center">
                    <button onClick={handleSelectAllInView} className="text-slate-500 hover:text-white">
                      <Square className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="col-span-6">Título da Mídia</div>
                  <div className="col-span-2">Categoria</div>
                  <div className="col-span-2 text-right">Duração</div>
                  <div className="col-span-1 text-center">Ações</div>
                </div>

                {filteredFiles.map(file => {
                  const isSelected = selectedPaths.includes(file.id);

                  return (
                    <div
                      key={file.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData("application/json", JSON.stringify({
                          path: file.id,
                          name: file.name,
                          type: "file"
                        }));
                      }}
                      className={`grid grid-cols-12 px-4 py-2.5 items-center text-xs font-mono transition ${
                        isSelected
                          ? "bg-indigo-950/40 text-indigo-200"
                          : "hover:bg-[#141414] text-slate-300"
                      }`}
                    >
                      <div className="col-span-1 flex items-center">
                        <button
                          onClick={() => handleToggleSelect(file.id)}
                          className="text-slate-600 hover:text-indigo-400"
                        >
                          {isSelected ? (
                            <CheckSquare className="w-4 h-4 text-indigo-400" />
                          ) : (
                            <Square className="w-4 h-4" />
                          )}
                        </button>
                      </div>

                      <div
                        onClick={() => setPreviewMedia(file)}
                        className="col-span-6 flex items-center space-x-2.5 truncate cursor-pointer pr-2"
                      >
                        <Video className="w-4 h-4 text-indigo-400 shrink-0" />
                        <span className="font-bold truncate text-slate-200 hover:text-indigo-300 transition">
                          {file.name}
                        </span>
                        {file.metadataJsonPath && (
                          <a
                            href={file.metadataJsonPath}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Arquivo de metadados .JSON TMDB"
                            onClick={(e) => e.stopPropagation()}
                            className="text-[9px] font-mono font-bold px-1.5 py-0.5 rounded bg-indigo-600/90 hover:bg-indigo-500 text-white flex items-center gap-0.5 shrink-0 ml-1.5"
                          >
                            <FileText className="w-2.5 h-2.5" />
                            <span>.JSON</span>
                          </a>
                        )}
                        {file.durationNeedsAttention && (
                          <span title="Duração precisa de atenção" className="text-amber-400 text-[10px]">
                            ⚠️
                          </span>
                        )}
                      </div>

                      <div className="col-span-2 text-[10px] uppercase font-bold text-slate-400">
                        {file.type || "Filme"}
                      </div>

                      <div className="col-span-2 text-right text-slate-300 font-bold">
                        {formatShortDuration(file.duration)}
                      </div>

                      <div className="col-span-1 flex items-center justify-center space-x-1">
                        <button
                          onClick={() => handleStartEditMedia(file)}
                          title="Editar"
                          className="p-1 hover:bg-[#222222] text-slate-400 hover:text-white rounded"
                        >
                          <Edit className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleOpenMoveModal([{ path: file.id, name: file.name }])}
                          title="Mover"
                          className="p-1 hover:bg-[#222222] text-slate-400 hover:text-indigo-400 rounded"
                        >
                          <Move className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() => handleDeleteItem({ name: file.name, path: file.id, isFolder: false })}
                          title="Excluir"
                          className="p-1 hover:bg-rose-950 text-slate-500 hover:text-rose-400 rounded"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* ========================================================= */}
      {/* MODAL: CRIAR NOVA PASTA / SUBPASTA                        */}
      {/* ========================================================= */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[#141414] border border-[#2B2B2B] rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#222222] pb-3">
              <div className="flex items-center space-x-2">
                <FolderPlus className="w-5 h-5 text-indigo-400" />
                <h4 className="text-sm font-bold text-white font-mono uppercase tracking-wider">
                  Criar Nova Subpasta
                </h4>
              </div>
              <button
                onClick={() => setShowCreateModal(false)}
                className="text-slate-500 hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="text-xs font-mono text-slate-400 bg-[#0A0A0A] p-2.5 rounded-lg border border-[#222222]">
              Pasta Pai: <strong className="text-indigo-300">{createParentPath}</strong>
            </div>

            <form onSubmit={handleCreateFolderSubmit} className="space-y-4">
              <div>
                <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">
                  Nome da Nova Subpasta
                </label>
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="Ex: Temporada 01, Ação, Extras, 2024..."
                  className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-indigo-500 rounded-lg py-2.5 px-3 text-xs text-white focus:outline-none font-mono"
                  required
                  autoFocus
                />
              </div>

              <div className="flex justify-end space-x-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="bg-transparent hover:bg-slate-800 text-slate-400 px-4 py-2 rounded-lg text-xs font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2 rounded-lg text-xs transition"
                >
                  {actionLoading ? "Criando..." : "Criar Subpasta"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: MOVER ITENS (FOLDER TREE PICKER)                  */}
      {/* ========================================================= */}
      {showMoveModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[#141414] border border-[#2B2B2B] rounded-2xl p-6 w-full max-w-lg shadow-2xl space-y-4 flex flex-col max-h-[85vh]">
            <div className="flex items-center justify-between border-b border-[#222222] pb-3 shrink-0">
              <div className="flex items-center space-x-2">
                <Move className="w-5 h-5 text-indigo-400" />
                <h4 className="text-sm font-bold text-white font-mono uppercase tracking-wider">
                  Mover {movingTargets.length} Item(ns)
                </h4>
              </div>
              <button
                onClick={() => setShowMoveModal(false)}
                className="text-slate-500 hover:text-slate-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-400 font-mono shrink-0">
              Selecione o diretório ou subpasta de destino na árvore abaixo:
            </p>

            <div className="flex-1 overflow-y-auto custom-scrollbar bg-[#0A0A0A] p-3 rounded-xl border border-[#222222] min-h-[260px]">
              {folderTree ? (
                renderTreePicker(folderTree)
              ) : (
                <div className="p-4 text-center text-xs text-slate-500 font-mono">
                  Carregando árvore...
                </div>
              )}
            </div>

            <div className="bg-indigo-950/40 border border-indigo-900/60 p-2.5 rounded-lg text-xs font-mono text-indigo-300 shrink-0">
              Destino selecionado: <strong>{selectedDestinationPath}</strong>
            </div>

            <div className="flex justify-end space-x-2 pt-2 border-t border-[#222222] shrink-0">
              <button
                type="button"
                onClick={() => setShowMoveModal(false)}
                className="bg-transparent hover:bg-slate-800 text-slate-400 px-4 py-2 rounded-lg text-xs font-semibold"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleExecuteMove}
                disabled={actionLoading}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-5 py-2 rounded-lg text-xs transition"
              >
                {actionLoading ? "Movendo..." : `Mover para "${selectedDestinationPath}"`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: RENOMEAR                                          */}
      {/* ========================================================= */}
      {renamingItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[#141414] border border-[#2B2B2B] rounded-2xl p-6 w-full max-w-md shadow-2xl space-y-4">
            <h4 className="text-sm font-bold text-white font-mono uppercase tracking-wider">
              Renomear Item
            </h4>
            <form onSubmit={handleRenameSubmit} className="space-y-4">
              <input
                type="text"
                value={renameNewName}
                onChange={(e) => setRenameNewName(e.target.value)}
                placeholder="Novo nome"
                className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-indigo-500 rounded-lg py-2.5 px-3 text-xs text-white focus:outline-none font-mono"
                required
                autoFocus
              />
              <div className="flex justify-end space-x-2">
                <button
                  type="button"
                  onClick={() => setRenamingItem(null)}
                  className="bg-transparent hover:bg-slate-800 text-slate-400 px-4 py-2 rounded-lg text-xs font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={actionLoading}
                  className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2 rounded-lg text-xs transition"
                >
                  {actionLoading ? "Renomeando..." : "Salvar"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: PREVIEW DE VÍDEO (PLAYER HTML5)                    */}
      {/* ========================================================= */}
      {previewMedia && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 backdrop-blur-md p-4 animate-in fade-in">
          <div className="bg-[#141414] border border-[#2B2B2B] rounded-2xl p-5 w-full max-w-3xl shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#222222] pb-3">
              <div className="flex items-center space-x-2.5 truncate">
                <Video className="w-5 h-5 text-indigo-400 shrink-0" />
                <h4 className="text-sm font-bold text-white truncate font-mono">
                  {previewMedia.name}
                </h4>
              </div>
              <button
                onClick={() => setPreviewMedia(null)}
                className="text-slate-500 hover:text-white p-1 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="relative aspect-video bg-black rounded-xl overflow-hidden border border-[#222222]">
              <video
                src={previewMedia.originalUrl || `/api/media/stream-local?path=${encodeURIComponent(previewMedia.path)}`}
                controls
                autoPlay
                className="w-full h-full object-contain"
              />
            </div>

            <div className="flex items-center justify-between text-xs font-mono text-slate-400">
              <span>Duração: <strong className="text-slate-200">{formatDuration(previewMedia.duration)}</strong></span>
              <span>Categoria: <strong className="text-indigo-400">{previewMedia.type || "Filme"}</strong></span>
              <button
                onClick={() => {
                  const itemToEdit = previewMedia;
                  setPreviewMedia(null);
                  handleStartEditMedia(itemToEdit);
                }}
                className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-3 py-1.5 rounded-lg text-xs transition"
              >
                Editar Metadados & Cortes
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* MODAL: VINCULAR VÍDEO / LINK MANUAL                       */}
      {/* ========================================================= */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="bg-[#141414] border border-[#2B2B2B] rounded-2xl p-6 w-full max-w-lg shadow-2xl space-y-4">
            <div className="flex items-center justify-between border-b border-[#222222] pb-3">
              <h4 className="text-sm font-bold text-white font-mono uppercase tracking-wider flex items-center gap-2">
                <LinkIcon className="w-4 h-4 text-sky-400" />
                <span>Vincular Caminho de Disco / Link</span>
              </h4>
              <button onClick={() => setShowManualModal(false)} className="text-slate-500 hover:text-white">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="bg-sky-950/30 border border-sky-800/40 p-3 rounded-xl text-xs text-sky-300 font-mono leading-relaxed">
              💡 <strong>Zero Cópia de Arquivo:</strong> Cole o caminho absoluto do vídeo no computador (ex: <code>C:\Videos\Filmes\filme.mp4</code> ou <code>/var/media/video.mkv</code>) ou uma URL HTTP/M3U8. Ele será transmitido sem duplicar armazenamento!
            </div>

            {manualError && (
              <div className="bg-rose-500/10 border border-rose-500/20 text-rose-400 text-xs p-3 rounded-lg font-mono">
                {manualError}
              </div>
            )}

            <form onSubmit={handleAddManualLink} className="space-y-4 font-mono text-xs">
              <div>
                <label className="block text-[10px] text-slate-400 uppercase tracking-wider mb-1">Título do Vídeo</label>
                <input
                  type="text"
                  value={manualTitle}
                  onChange={(e) => setManualTitle(e.target.value)}
                  placeholder="Ex: Matrix Resurrections, Episódio 01, etc."
                  className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-sky-500 rounded-lg py-2.5 px-3 text-white focus:outline-none"
                  required
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-[10px] text-slate-400 uppercase tracking-wider mb-1">Caminho de Disco ou URL Direta</label>
                <input
                  type="text"
                  value={manualUrl}
                  onChange={(e) => setManualUrl(e.target.value)}
                  placeholder="Ex: C:\Filmes\Matrix.mp4 OU https://site.com/video.mp4"
                  className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-sky-500 rounded-lg py-2.5 px-3 text-white focus:outline-none"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[10px] text-slate-400 uppercase tracking-wider mb-1">Categoria</label>
                  <select
                    value={manualType}
                    onChange={(e) => setManualType(e.target.value)}
                    className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-sky-500 rounded-lg py-2.5 px-3 text-white focus:outline-none"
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
                  <label className="block text-[10px] text-slate-400 uppercase tracking-wider mb-1">Duração Estimada</label>
                  <input
                    type="text"
                    value={manualDurationInput}
                    onChange={(e) => setManualDurationInput(e.target.value)}
                    placeholder="Ex: 10:00 ou 600"
                    className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-sky-500 rounded-lg py-2.5 px-3 text-white focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div className="flex justify-end space-x-2 pt-2 border-t border-[#222222]">
                <button
                  type="button"
                  onClick={() => setShowManualModal(false)}
                  className="bg-transparent hover:bg-slate-800 text-slate-400 px-4 py-2 rounded-lg text-xs"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={addingManualLink}
                  className="bg-sky-600 hover:bg-sky-500 text-white font-bold px-4 py-2 rounded-lg text-xs transition"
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

      {/* INLINE MEDIA EDITOR */}
      {editingMedia && (
        <div className="mt-8 border-t border-[#222222] pt-8 animate-fadeIn w-full" id="editing-media-section">
          <div className="bg-[#141414] border border-[#222222] rounded-2xl w-full shadow-2xl relative overflow-hidden flex flex-col">
            <div className="flex items-center justify-between border-b border-[#222222] px-6 py-4 bg-[#0A0A0A]">
              <div className="flex items-center space-x-2.5">
                <Video className="w-5 h-5 text-indigo-400 animate-pulse" />
                <h4 className="text-sm font-bold text-slate-100 uppercase tracking-widest font-mono">
                  Editor de Propriedades da Mídia
                </h4>
              </div>
              <button
                type="button"
                onClick={() => setEditingMedia(null)}
                className="text-slate-400 hover:text-white transition p-1.5 bg-[#1A1A1A] hover:bg-[#222222] rounded-full"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-6">
              {isEditingBreaks ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between bg-[#0A0A0A] p-3 rounded-lg border border-[#222222]">
                    <span className="text-xs font-mono text-slate-400 uppercase tracking-wider">
                      Definindo intervalos comerciais para: <strong className="text-emerald-400">{editingMedia.title}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsEditingBreaks(false)}
                      className="text-xs bg-[#1A1A1A] hover:bg-[#222222] text-slate-200 px-3 py-1 rounded font-semibold transition border border-[#333333]"
                    >
                      Voltar ao Form
                    </button>
                  </div>
                  <div className="bg-[#0A0A0A] p-4 rounded-xl border border-[#222222]">
                    <VideoBreaksEditor
                      content={editingMedia}
                      onRefresh={async () => {
                        const res = await fetch(`/api/contents`);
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
                      <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5 flex justify-between items-center">
                        <span>Título da Mídia</span>
                      </label>
                      <div className="flex gap-2">
                        <input
                          type="text"
                          value={editingMediaForm.title}
                          onChange={(e) => setEditingMediaForm({ ...editingMediaForm, title: e.target.value })}
                          placeholder="Digite o título da mídia"
                          className="flex-1 bg-[#0A0A0A] border border-[#333333] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none"
                          required
                        />
                        <button
                          type="button"
                          onClick={handleSearchTmdbForMedia}
                          disabled={searchingTmdb}
                          className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:bg-indigo-800 text-white font-mono text-[10px] uppercase font-bold rounded-lg transition flex items-center gap-1.5"
                        >
                          {searchingTmdb ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                          <span>Buscar TMDB</span>
                        </button>
                      </div>

                      {tmdbSearchResults.length > 0 && (
                        <div className="mt-3 bg-slate-950 border border-slate-800 rounded-xl overflow-hidden shadow-xl max-h-60 overflow-y-auto divide-y divide-slate-900">
                          {tmdbSearchResults.map((result) => (
                            <div
                              key={result.id}
                              className="p-2.5 flex items-start gap-3 hover:bg-slate-900/40 transition cursor-pointer"
                              onClick={() => handleSelectTmdbResult(result)}
                            >
                              <div className="flex-1 min-w-0">
                                <h6 className="text-xs font-bold text-slate-200">{result.title}</h6>
                                <p className="text-[10px] font-mono text-slate-500">{result.year} • Avaliação: {result.rating}/10</p>
                              </div>
                              <span className="text-[10px] font-mono text-indigo-400">Selecionar</span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div>
                      <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Categoria / Tipo</label>
                      <select
                        value={editingMediaForm.type}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, type: e.target.value })}
                        className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none"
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
                      <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Classificação Indicativa</label>
                      <select
                        value={editingMediaForm.ratingTag}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, ratingTag: e.target.value })}
                        className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none"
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
                      <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Caminho / URL de Vídeo</label>
                      <input
                        type="text"
                        value={editingMediaForm.url}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, url: e.target.value })}
                        className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none font-mono"
                        required
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Duração (Segundos)</label>
                      <input
                        type="number"
                        value={editingMediaForm.duration}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, duration: Number(e.target.value) })}
                        className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none font-mono"
                        required
                      />
                    </div>

                    <div>
                      <label className="block text-[10px] font-mono text-slate-400 uppercase tracking-wider mb-1.5">Poster / Backdrop URL</label>
                      <input
                        type="text"
                        value={editingMediaForm.backdropUrl}
                        onChange={(e) => setEditingMediaForm({ ...editingMediaForm, backdropUrl: e.target.value })}
                        placeholder="https://..."
                        className="w-full bg-[#0A0A0A] border border-[#333333] focus:border-indigo-500 rounded-lg py-2 px-3 text-xs text-white focus:outline-none"
                      />
                    </div>
                  </div>

                  {/* Cuts / Breaks button */}
                  <div className="bg-[#0A0A0A] p-4 rounded-xl border border-[#222222] flex items-center justify-between">
                    <div>
                      <h5 className="text-xs font-bold text-white flex items-center gap-1.5">
                        <Scissors className="w-3.5 h-3.5 text-indigo-400" />
                        <span>Intervalos Comerciais & Capítulos</span>
                      </h5>
                      <p className="text-[10px] text-slate-400 font-mono mt-0.5">
                        {editingMedia.breaks ? editingMedia.breaks.length : 0} intervalo(s) configurado(s).
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setIsEditingBreaks(true)}
                      className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-4 py-2 rounded-lg text-xs transition"
                    >
                      Abrir Editor de Cortes
                    </button>
                  </div>

                  <div className="flex justify-end space-x-2 pt-4 border-t border-[#222222]">
                    <button
                      type="button"
                      onClick={() => setEditingMedia(null)}
                      className="bg-transparent hover:bg-slate-800 text-slate-400 px-4 py-2 rounded-lg text-xs"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={actionLoading}
                      className="bg-indigo-600 hover:bg-indigo-500 text-white font-bold px-5 py-2 rounded-lg text-xs transition"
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
    </div>
  );
}
