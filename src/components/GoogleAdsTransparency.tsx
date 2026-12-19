/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect } from "react";
import {
  Search,
  Globe,
  ExternalLink,
  Download,
  Layers,
  Check,
  Copy,
  AlertCircle,
  RefreshCw,
  ArrowUpRight,
  Maximize2,
  X,
  ChevronRight,
  Film,
  Image as ImageIcon,
} from "lucide-react";
import { GoogleAdsAdvertiser, GoogleAdsCreative } from "../types.js";

interface GoogleAdsTransparencyProps {
  onAssetImported?: () => void;
  onNavigateToAssets?: () => void;
}

interface RegionItem {
  code: string;
  name: string;
  regionNum: number;
}

interface CreativesApiResponse {
  creatives?: GoogleAdsCreative[];
  regionFallback?: boolean;
}

const POPULAR_BRANDS = [
  { name: "Coca-Cola", query: "Coca-Cola" },
  { name: "Nike", query: "Nike" },
  { name: "Mercado Livre", query: "Mercado Livre" },
  { name: "Netflix", query: "Netflix" },
  { name: "Samsung", query: "Samsung" },
  { name: "Nubank", query: "Nubank" },
  { name: "Amazon", query: "Amazon" },
  { name: "McDonald's", query: "McDonald's" },
  { name: "Shopee", query: "Shopee" },
  { name: "Apple", query: "apple.com" },
  { name: "Disney+", query: "Disney" },
];

function getCreativeThumbnail(creative: GoogleAdsCreative): string | undefined {
  if (creative.imageUrl) return creative.imageUrl;
  if (creative.youtubeVideoId) {
    return `https://i.ytimg.com/vi/${creative.youtubeVideoId}/hqdefault.jpg`;
  }
  return undefined;
}

function getPreviewIframeSrc(creative: GoogleAdsCreative): string | undefined {
  if (creative.htmlPreviewUrl) return creative.htmlPreviewUrl;
  if (creative.previewUrl) {
    return `/api/ads-transparency/render-preview?previewUrl=${encodeURIComponent(
      creative.previewUrl
    )}`;
  }
  return undefined;
}

export default function GoogleAdsTransparency({
  onAssetImported,
  onNavigateToAssets,
}: GoogleAdsTransparencyProps) {
  const [searchQuery, setSearchQuery] = useState("Coca-Cola");
  const [selectedRegion, setSelectedRegion] = useState("BR");
  const [regions, setRegions] = useState<RegionItem[]>([
    { code: "BR", name: "Brasil", regionNum: 2076 },
    { code: "anywhere", name: "Global (Qualquer País)", regionNum: 0 },
  ]);
  const [formatFilter, setFormatFilter] = useState<
    "ALL" | "IMAGE" | "VIDEO" | "TEXT"
  >("ALL");
  const [limitCount] = useState(24);

  const [isSearching, setIsSearching] = useState(false);
  const [isLoadingCreatives, setIsLoadingCreatives] = useState(false);
  const [advertisers, setAdvertisers] = useState<GoogleAdsAdvertiser[]>([]);
  const [selectedAdvertiser, setSelectedAdvertiser] =
    useState<GoogleAdsAdvertiser | null>(null);
  const [creatives, setCreatives] = useState<GoogleAdsCreative[]>([]);
  const [regionFallback, setRegionFallback] = useState(false);
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [importModalCreative, setImportModalCreative] =
    useState<GoogleAdsCreative | null>(null);
  const [importType, setImportType] = useState<"commercial" | "overlay">(
    "commercial"
  );
  const [importTitle, setImportTitle] = useState("");
  const [importDuration, setImportDuration] = useState(15);
  const [importWeight, setImportWeight] = useState(5);
  const [importOverlayPos, setImportOverlayPos] = useState<
    "bottom-right" | "bottom-left" | "top-right" | "top-left"
  >("bottom-right");
  const [isImporting, setIsImporting] = useState(false);
  const [toastMessage, setToastMessage] = useState<{
    text: string;
    type: "success" | "error";
  } | null>(null);

  const [previewModalCreative, setPreviewModalCreative] =
    useState<GoogleAdsCreative | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/ads-transparency/regions")
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data) && data.length > 0) {
          setRegions(data);
        }
      })
      .catch(() => {});

    handleSearch("Coca-Cola", "BR");
  }, []);

  const showToast = (
    text: string,
    type: "success" | "error" = "success"
  ) => {
    setToastMessage({ text, type });
    setTimeout(() => {
      setToastMessage(null);
    }, 5000);
  };

  const handleSearch = async (
    queryToSearch = searchQuery,
    regionToUse = selectedRegion
  ) => {
    const q = queryToSearch.trim();
    if (!q) return;

    setIsSearching(true);
    setErrorMessage(null);
    setCreatives([]);
    setRegionFallback(false);
    setSelectedAdvertiser(null);

    try {
      const res = await fetch(
        `/api/ads-transparency/search?q=${encodeURIComponent(
          q
        )}&region=${encodeURIComponent(regionToUse)}`
      );
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || `Erro HTTP ${res.status}`);
      }

      const advs: GoogleAdsAdvertiser[] = Array.isArray(data) ? data : [];
      setAdvertisers(advs);

      if (advs.length > 0) {
        const first = advs[0];
        setSelectedAdvertiser(first);
        await loadCreatives(first, regionToUse, formatFilter, limitCount);
      } else {
        setErrorMessage(
          `Nenhum anunciante encontrado para "${q}". Tente outro nome, domínio (ex: apple.com) ou cole um link adstransparency.google.com/advertiser/AR...`
        );
      }
    } catch (err: any) {
      setErrorMessage(
        `Falha ao consultar Google Ads Transparency: ${err.message || "erro de rede"}`
      );
    } finally {
      setIsSearching(false);
    }
  };

  const loadCreatives = async (
    adv: GoogleAdsAdvertiser,
    regionToUse = selectedRegion,
    fmt = formatFilter,
    count = limitCount
  ) => {
    setIsLoadingCreatives(true);
    setErrorMessage(null);
    setRegionFallback(false);
    setBrokenImages({});

    try {
      const params = new URLSearchParams({
        advertiserId: adv.id,
        region: regionToUse,
        format: fmt,
        count: String(count),
      });
      if (adv.domain) {
        params.set("domain", adv.domain);
      }

      const res = await fetch(
        `/api/ads-transparency/creatives?${params.toString()}`
      );
      const payload: CreativesApiResponse | GoogleAdsCreative[] | null =
        await res.json().catch(() => null);

      if (!res.ok) {
        throw new Error(
          (payload as any)?.error || `Erro HTTP ${res.status}`
        );
      }

      const list: GoogleAdsCreative[] = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.creatives)
          ? payload.creatives
          : [];
      const didFallback =
        !Array.isArray(payload) && Boolean(payload?.regionFallback);

      setCreatives(list);
      setRegionFallback(didFallback);

      if (list.length === 0) {
        setErrorMessage(
          `Nenhum criativo encontrado para ${adv.name} no filtro selecionado.`
        );
      }
    } catch (err: any) {
      setErrorMessage(
        `Falha ao carregar anúncios: ${err.message || "erro desconhecido"}`
      );
    } finally {
      setIsLoadingCreatives(false);
    }
  };

  const handleSelectAdvertiser = (adv: GoogleAdsAdvertiser) => {
    setSelectedAdvertiser(adv);
    loadCreatives(adv, selectedRegion, formatFilter, limitCount);
  };

  const openImportModal = (
    creative: GoogleAdsCreative,
    type: "commercial" | "overlay"
  ) => {
    setImportModalCreative(creative);
    setImportType(type);
    const brand =
      creative.advertiserName || selectedAdvertiser?.name || "Anunciante";
    const dim = creative.dimensions ? ` (${creative.dimensions})` : "";

    if (type === "commercial") {
      setImportTitle(`[Comercial] ${brand}${dim}`);
      setImportDuration(creative.youtubeVideoId ? 30 : 15);
    } else {
      setImportTitle(`Patrocínio · ${brand}`);
    }
  };

  const handleConfirmImport = async () => {
    if (!importModalCreative) return;
    const thumb = getCreativeThumbnail(importModalCreative);
    const hasMedia = Boolean(
      importModalCreative.imageUrl ||
        importModalCreative.previewUrl ||
        importModalCreative.youtubeVideoId
    );
    if (!hasMedia) {
      showToast(
        "Este criativo não possui imagem, vídeo ou preview capturável.",
        "error"
      );
      return;
    }

    setIsImporting(true);
    try {
      if (importType === "commercial") {
        const res = await fetch("/api/ads-transparency/import-commercial", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            creativeId: importModalCreative.id,
            advertiserName:
              importModalCreative.advertiserName ||
              selectedAdvertiser?.name ||
              "Anunciante",
            title: importTitle.trim() || undefined,
            imageUrl: importModalCreative.imageUrl || thumb,
            previewUrl: importModalCreative.previewUrl,
            youtubeVideoId: importModalCreative.youtubeVideoId,
            duration: importDuration,
            weight: importWeight,
          }),
        });
        const errData = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(errData.error || "Falha ao importar comercial");
        }
        showToast(
          `Comercial gerado em .mp4 e adicionado ao acervo (${importDuration}s).`
        );
      } else {
        const res = await fetch("/api/ads-transparency/import-overlay", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            creativeId: importModalCreative.id,
            advertiserName:
              importModalCreative.advertiserName ||
              selectedAdvertiser?.name ||
              "Patrocinador",
            title: importTitle.trim() || undefined,
            imageUrl: importModalCreative.imageUrl || thumb,
            previewUrl: importModalCreative.previewUrl,
            position: importOverlayPos,
          }),
        });
        const errData = await res.json().catch(() => ({}));
        if (!res.ok) {
          throw new Error(errData.error || "Falha ao criar banner overlay");
        }
        showToast(
          "Banner de patrocínio criado e ativado nos overlays do FFmpeg."
        );
      }

      setImportModalCreative(null);
      onAssetImported?.();
    } catch (err: any) {
      showToast(`Erro ao importar: ${err.message}`, "error");
    } finally {
      setIsImporting(false);
    }
  };

  const handleCopyLink = (url: string, id: string) => {
    if (!url) return;
    navigator.clipboard.writeText(url).then(() => {
      setCopiedId(id);
      showToast("Link copiado para a área de transferência.");
      setTimeout(() => setCopiedId(null), 2200);
    });
  };

  return (
    <div className="space-y-6" id="google-ads-transparency-view">
      {toastMessage && (
        <div
          className={`fixed top-5 right-5 z-50 px-4 py-3 rounded-xl border flex items-center gap-3 shadow-2xl ${
            toastMessage.type === "success"
              ? "bg-[#13161B] border-emerald-600/60 text-emerald-100"
              : "bg-[#13161B] border-rose-600/60 text-rose-100"
          }`}
        >
          {toastMessage.type === "success" ? (
            <Check className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span className="text-xs font-medium">{toastMessage.text}</span>
          {onNavigateToAssets && toastMessage.type === "success" && (
            <button
              type="button"
              onClick={onNavigateToAssets}
              className="text-xs text-rose-400 hover:text-rose-300 font-medium cursor-pointer ml-1 whitespace-nowrap"
            >
              Ver comerciais →
            </button>
          )}
        </div>
      )}

      {/* SEARCH & CONTROLS PANEL */}
      <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-slate-100">
              Google Ads Transparency Center
            </h2>
            <p className="text-xs text-slate-400 mt-1 max-w-2xl">
              Pesquise marcas, domínios ou cole um link oficial de anunciante para importar comerciais (.mp4) e banners no FFmpeg.
            </p>
          </div>

          {onNavigateToAssets && (
            <button
              type="button"
              onClick={onNavigateToAssets}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] border border-[#252A33] text-slate-200 text-xs font-medium cursor-pointer shrink-0 whitespace-nowrap"
            >
              <span>Biblioteca de comerciais</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 pt-2 border-t border-[#252A33]">
          <div className="lg:col-span-6 relative">
            <Search className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handleSearch()}
              placeholder="Marca, domínio ou link adstransparency.google.com/advertiser/AR..."
              className="w-full bg-[#0D0F12] border border-[#252A33] focus:border-rose-500 rounded-lg pl-9 pr-8 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="lg:col-span-3">
            <select
              value={selectedRegion}
              onChange={(e) => {
                const reg = e.target.value;
                setSelectedRegion(reg);
                if (selectedAdvertiser) {
                  loadCreatives(selectedAdvertiser, reg, formatFilter, limitCount);
                } else if (searchQuery.trim()) {
                  handleSearch(searchQuery, reg);
                }
              }}
              className="w-full bg-[#0D0F12] border border-[#252A33] focus:border-rose-500 rounded-lg px-3 py-2 text-xs text-slate-200 focus:outline-none"
            >
              {regions.map((r) => (
                <option key={r.code} value={r.code}>
                  {r.name}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-3">
            <button
              type="button"
              onClick={() => handleSearch()}
              disabled={isSearching || !searchQuery.trim()}
              className="w-full bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white font-medium text-xs py-2 px-4 rounded-lg flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
            >
              {isSearching ? (
                <>
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>Buscando...</span>
                </>
              ) : (
                <>
                  <Search className="w-3.5 h-3.5" />
                  <span>Buscar anúncios</span>
                </>
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center flex-wrap gap-1.5 text-xs">
          <span className="text-slate-500 mr-1">Sugestões:</span>
          {POPULAR_BRANDS.map((b) => (
            <button
              key={b.name}
              type="button"
              onClick={() => {
                setSearchQuery(b.query);
                handleSearch(b.query, selectedRegion);
              }}
              className="px-2.5 py-1 rounded-md bg-[#0D0F12] hover:bg-[#1B1F26] border border-[#252A33] text-slate-300 hover:text-white text-xs cursor-pointer whitespace-nowrap"
            >
              {b.name}
            </button>
          ))}
        </div>
      </section>

      {/* ADVERTISERS & FORMAT FILTER */}
      {advertisers.length > 0 && (
        <section className="bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="text-xs font-medium text-slate-300 tabular-nums">
              Anunciantes encontrados ({advertisers.length})
            </span>

            <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[#0D0F12] border border-[#252A33]">
              {(
                [
                  { id: "ALL", label: "Todos" },
                  { id: "IMAGE", label: "Imagens" },
                  { id: "VIDEO", label: "Vídeos" },
                  { id: "TEXT", label: "Texto" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setFormatFilter(tab.id);
                    if (selectedAdvertiser) {
                      loadCreatives(
                        selectedAdvertiser,
                        selectedRegion,
                        tab.id,
                        limitCount
                      );
                    }
                  }}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer whitespace-nowrap ${
                    formatFilter === tab.id
                      ? "bg-[#1B1F26] text-slate-100"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 overflow-x-auto pb-1">
            {advertisers.map((adv) => {
              const isSelected = selectedAdvertiser?.id === adv.id;
              return (
                <button
                  key={adv.id}
                  type="button"
                  onClick={() => handleSelectAdvertiser(adv)}
                  className={`shrink-0 flex items-center gap-2 px-3 py-2 rounded-lg border text-left text-xs cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                      : "bg-[#0D0F12] border-[#252A33] text-slate-300 hover:text-white"
                  }`}
                >
                  <span className="font-medium truncate max-w-[180px]">
                    {adv.name}
                  </span>
                  <span className="text-slate-500 tabular-nums whitespace-nowrap">
                    {[
                      adv.country,
                      adv.adsCount ? `${adv.adsCount} anúncios` : adv.domain,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {regionFallback && !isLoadingCreatives && (
        <div className="bg-[#13161B] border border-amber-600/40 rounded-xl px-4 py-3 flex items-center gap-2.5 text-xs text-amber-200">
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            Nenhum anúncio ativo na região selecionada ({selectedRegion}). Exibindo criativos globais deste anunciante.
          </span>
        </div>
      )}

      {errorMessage && (
        <div className="bg-[#13161B] border border-rose-600/40 rounded-xl px-4 py-3 flex items-center gap-2.5 text-xs text-rose-200">
          <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {isLoadingCreatives && (
        <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-12 text-center space-y-2.5">
          <RefreshCw className="w-6 h-6 text-rose-500 animate-spin mx-auto" />
          <p className="text-sm font-medium text-slate-200">
            Resolvendo anúncios e miniaturas do Google Ads Transparency...
          </p>
        </div>
      )}

      {/* CREATIVES GRID */}
      {!isLoadingCreatives && creatives.length > 0 && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-slate-400 tabular-nums">
              <span className="font-medium text-slate-200">
                {selectedAdvertiser?.name}
              </span>{" "}
              · {creatives.length} criativo(s)
            </div>

            {selectedAdvertiser && (
              <a
                href={`https://adstransparency.google.com/advertiser/${selectedAdvertiser.id}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-rose-400 hover:text-rose-300"
              >
                <span>Ver página oficial no Google</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {creatives.map((creative) => {
              const thumbUrl = getCreativeThumbnail(creative);
              const previewFrameSrc = getPreviewIframeSrc(creative);
              const canImportCommercial = Boolean(
                creative.imageUrl || creative.previewUrl || creative.youtubeVideoId
              );
              const canImportOverlay = Boolean(
                creative.imageUrl || creative.previewUrl
              );
              const directCopyUrl =
                creative.imageUrl ||
                creative.previewUrl ||
                creative.transparencyUrl;
              const isImgBroken = Boolean(brokenImages[creative.id]);

              return (
                <article
                  key={creative.id}
                  className="bg-[#13161B] border border-[#252A33] rounded-xl overflow-hidden flex flex-col"
                >
                  {/* Visual Preview */}
                  <div className="h-48 bg-[#0D0F12] border-b border-[#252A33] relative flex items-center justify-center overflow-hidden p-2">
                    {thumbUrl && !isImgBroken ? (
                      <img
                        src={thumbUrl}
                        referrerPolicy="no-referrer"
                        alt={`Anúncio de ${creative.advertiserName}`}
                        onError={() =>
                          setBrokenImages((prev) => ({
                            ...prev,
                            [creative.id]: true,
                          }))
                        }
                        className="max-h-full max-w-full object-contain rounded"
                        loading="lazy"
                      />
                    ) : previewFrameSrc ? (
                      <iframe
                        src={previewFrameSrc}
                        title={`Preview ${creative.id}`}
                        sandbox="allow-scripts allow-same-origin"
                        className="w-full h-full border-0 bg-[#0D0F12] pointer-events-none"
                        loading="lazy"
                      />
                    ) : (
                      <div className="text-center px-4 text-xs text-slate-500 flex flex-col items-center gap-1.5">
                        {creative.format === "VIDEO" ? (
                          <Film className="w-6 h-6 text-slate-600" />
                        ) : (
                          <ImageIcon className="w-6 h-6 text-slate-600" />
                        )}
                        <span>
                          {creative.format === "VIDEO"
                            ? "Anúncio em vídeo"
                            : creative.format === "TEXT"
                              ? "Anúncio de pesquisa (texto)"
                              : "Sem miniatura direta"}
                        </span>
                      </div>
                    )}

                    {(thumbUrl || previewFrameSrc) && (
                      <button
                        type="button"
                        onClick={() => setPreviewModalCreative(creative)}
                        title="Ampliar anúncio"
                        className="absolute top-2 right-2 p-1.5 rounded-md bg-black/75 hover:bg-black text-slate-200 border border-white/10 cursor-pointer"
                      >
                        <Maximize2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Card Body — Unboxed inline metadata (Zero-Pill Discipline) */}
                  <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                    <div className="space-y-1">
                      <div className="text-xs font-medium text-slate-100 truncate">
                        {creative.advertiserName || selectedAdvertiser?.name}
                      </div>
                      <div className="text-[11px] text-slate-400 tabular-nums truncate">
                        {[
                          creative.format === "VIDEO"
                            ? creative.youtubeVideoId
                              ? "Vídeo YouTube"
                              : "Vídeo"
                            : creative.format === "IMAGE"
                              ? "Display / Imagem"
                              : "Texto",
                          creative.dimensions,
                          creative.lastShown
                            ? new Date(creative.lastShown).toLocaleDateString(
                                "pt-BR"
                              )
                            : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>

                    <div className="space-y-1.5 pt-2 border-t border-[#252A33]">
                      <button
                        type="button"
                        onClick={() => openImportModal(creative, "commercial")}
                        disabled={!canImportCommercial}
                        className="w-full bg-rose-600 hover:bg-rose-500 disabled:bg-[#1B1F26] disabled:text-slate-500 disabled:cursor-not-allowed text-white font-medium text-xs py-2 px-3 rounded-lg flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Importar comercial</span>
                      </button>

                      <div className="grid grid-cols-2 gap-1.5">
                        <button
                          type="button"
                          onClick={() => openImportModal(creative, "overlay")}
                          disabled={!canImportOverlay}
                          className="w-full bg-[#1B1F26] hover:bg-[#252A33] disabled:opacity-40 disabled:cursor-not-allowed text-slate-200 text-[11px] font-medium py-1.5 px-2 rounded-lg flex items-center justify-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <Layers className="w-3 h-3" />
                          <span>Criar banner</span>
                        </button>

                        <a
                          href={creative.transparencyUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="w-full bg-[#0D0F12] hover:bg-[#1B1F26] border border-[#252A33] text-slate-300 text-[11px] font-medium py-1.5 px-2 rounded-lg flex items-center justify-center gap-1 whitespace-nowrap"
                        >
                          <ArrowUpRight className="w-3 h-3" />
                          <span>Abrir Google</span>
                        </a>
                      </div>

                      {directCopyUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            handleCopyLink(directCopyUrl, creative.id)
                          }
                          className="w-full text-center text-[11px] text-slate-500 hover:text-slate-200 py-0.5 flex items-center justify-center gap-1 cursor-pointer"
                        >
                          {copiedId === creative.id ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span className="text-emerald-400">Copiado</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>Copiar link direto</span>
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {!isSearching &&
        !isLoadingCreatives &&
        creatives.length === 0 &&
        !errorMessage && (
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-12 text-center space-y-2">
            <Globe className="w-8 h-8 text-slate-600 mx-auto" />
            <p className="text-sm font-medium text-slate-200">
              Pronto para pesquisar anúncios oficiais
            </p>
            <p className="text-xs text-slate-400 max-w-md mx-auto">
              Digite o nome da marca, domínio ou cole a URL de um anunciante do Google Ads Transparency acima.
            </p>
          </div>
        )}

      {/* IMPORT MODAL */}
      {importModalCreative && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="bg-[#13161B] border border-[#252A33] rounded-xl max-w-lg w-full p-5 space-y-4 text-slate-200">
            <div className="flex items-center justify-between border-b border-[#252A33] pb-3">
              <div>
                <h3 className="text-sm font-semibold text-slate-100">
                  {importType === "commercial"
                    ? "Importar comercial para intervalos"
                    : "Criar banner de patrocínio (overlay FFmpeg)"}
                </h3>
                <p className="text-xs text-slate-400 mt-0.5 tabular-nums">
                  {importModalCreative.advertiserName ||
                    selectedAdvertiser?.name}{" "}
                  · {importModalCreative.id.slice(-10)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setImportModalCreative(null)}
                className="text-slate-400 hover:text-white p-1 rounded-md cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {getCreativeThumbnail(importModalCreative) && (
              <div className="h-32 bg-[#0D0F12] rounded-lg border border-[#252A33] flex items-center justify-center p-2">
                <img
                  src={getCreativeThumbnail(importModalCreative)}
                  referrerPolicy="no-referrer"
                  alt="Preview do anúncio"
                  className="max-h-full max-w-full object-contain"
                />
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label className="block text-slate-300 font-medium mb-1">
                  Título no sistema
                </label>
                <input
                  type="text"
                  value={importTitle}
                  onChange={(e) => setImportTitle(e.target.value)}
                  className="w-full bg-[#0D0F12] border border-[#252A33] focus:border-rose-500 rounded-lg px-3 py-2 text-slate-100 focus:outline-none"
                />
              </div>

              {importType === "commercial" ? (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-slate-300 font-medium mb-1">
                      Duração (segundos)
                    </label>
                    <div className="flex gap-1 mb-1.5">
                      {[10, 15, 30, 45].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          onClick={() => setImportDuration(sec)}
                          className={`flex-1 py-1 rounded border text-xs tabular-nums cursor-pointer ${
                            importDuration === sec
                              ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                              : "bg-[#0D0F12] border-[#252A33] text-slate-400"
                          }`}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                    <input
                      type="number"
                      min={5}
                      max={180}
                      value={importDuration}
                      onChange={(e) =>
                        setImportDuration(
                          Math.max(5, parseInt(e.target.value, 10) || 15)
                        )
                      }
                      className="w-full bg-[#0D0F12] border border-[#252A33] rounded-lg px-3 py-1.5 font-mono text-slate-100 tabular-nums"
                    />
                  </div>

                  <div>
                    <label className="block text-slate-300 font-medium mb-1">
                      Peso na rotação ({importWeight}/10)
                    </label>
                    <input
                      type="range"
                      min={1}
                      max={10}
                      value={importWeight}
                      onChange={(e) =>
                        setImportWeight(parseInt(e.target.value, 10))
                      }
                      className="w-full accent-rose-600 mt-2"
                    />
                  </div>
                </div>
              ) : (
                <div>
                  <label className="block text-slate-300 font-medium mb-1.5">
                    Posição do banner no vídeo
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    {(
                      [
                        { id: "bottom-right", label: "Inferior direito" },
                        { id: "bottom-left", label: "Inferior esquerdo" },
                        { id: "top-right", label: "Superior direito" },
                        { id: "top-left", label: "Superior esquerdo" },
                      ] as const
                    ).map((pos) => (
                      <button
                        key={pos.id}
                        type="button"
                        onClick={() => setImportOverlayPos(pos.id)}
                        className={`p-2 rounded-lg border text-left text-xs cursor-pointer ${
                          importOverlayPos === pos.id
                            ? "bg-[#1B1F26] border-rose-500 text-slate-100"
                            : "bg-[#0D0F12] border-[#252A33] text-slate-400 hover:text-white"
                        }`}
                      >
                        {pos.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#252A33]">
              <button
                type="button"
                onClick={() => setImportModalCreative(null)}
                disabled={isImporting}
                className="px-3.5 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-200 text-xs font-medium cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={handleConfirmImport}
                disabled={isImporting || !importTitle.trim()}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
              >
                {isImporting ? (
                  <>
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    <span>Processando...</span>
                  </>
                ) : (
                  <>
                    <Check className="w-3.5 h-3.5" />
                    <span>Confirmar importação</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PREVIEW / ZOOM MODAL */}
      {previewModalCreative && (
        <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-6">
          <div className="relative max-w-4xl w-full bg-[#13161B] border border-[#252A33] rounded-xl p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div className="text-sm font-medium text-slate-100 truncate">
                {previewModalCreative.advertiserName ||
                  selectedAdvertiser?.name}
                {previewModalCreative.dimensions
                  ? ` · ${previewModalCreative.dimensions}`
                  : ""}
              </div>
              <button
                type="button"
                onClick={() => setPreviewModalCreative(null)}
                className="text-slate-400 hover:text-white p-1 rounded-md cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg overflow-hidden flex items-center justify-center min-h-[320px] max-h-[70vh]">
              {previewModalCreative.youtubeVideoId ? (
                <iframe
                  src={`https://www.youtube.com/embed/${previewModalCreative.youtubeVideoId}?autoplay=1`}
                  title="Preview do comercial no YouTube"
                  className="w-full aspect-video border-0"
                  allow="autoplay; encrypted-media"
                  allowFullScreen
                />
              ) : previewModalCreative.imageUrl ? (
                <img
                  src={previewModalCreative.imageUrl}
                  referrerPolicy="no-referrer"
                  alt="Preview ampliado"
                  className="max-h-[68vh] max-w-full object-contain"
                />
              ) : getPreviewIframeSrc(previewModalCreative) ? (
                <iframe
                  src={getPreviewIframeSrc(previewModalCreative)}
                  title="Preview interativo"
                  sandbox="allow-scripts allow-same-origin"
                  className="w-full h-[60vh] border-0 bg-[#0D0F12]"
                />
              ) : null}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = previewModalCreative;
                  setPreviewModalCreative(null);
                  openImportModal(target, "overlay");
                }}
                disabled={
                  !previewModalCreative.imageUrl &&
                  !previewModalCreative.previewUrl
                }
                className="px-3.5 py-2 rounded-lg bg-[#1B1F26] hover:bg-[#252A33] text-slate-100 text-xs font-medium flex items-center gap-1.5 cursor-pointer disabled:opacity-40"
              >
                <Layers className="w-3.5 h-3.5" />
                <span>Criar banner overlay</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = previewModalCreative;
                  setPreviewModalCreative(null);
                  openImportModal(target, "commercial");
                }}
                className="px-4 py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Importar como comercial</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
