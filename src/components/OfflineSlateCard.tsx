/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from "react";
import { Image as ImageIcon, Upload, RotateCcw, CheckCircle2, AlertTriangle } from "lucide-react";

interface SlateInfo {
  exists: boolean;
  isCustom: boolean;
  filename: string;
  imageUrl: string;
  updatedAt: number | null;
}

export default function OfflineSlateCard() {
  const [info, setInfo] = useState<SlateInfo | null>(null);
  const [uploading, setUploading] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const loadInfo = useCallback(async () => {
    try {
      const res = await fetch("/api/live/offline-slate");
      if (res.ok) {
        const json = await res.json();
        setInfo(json);
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  const handleUpload = async (file: File) => {
    setUploading(true);
    setFeedback(null);
    try {
      const form = new FormData();
      form.append("slateImage", file);
      const res = await fetch("/api/live/offline-slate", {
        method: "POST",
        body: form,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || "Falha ao enviar imagem.");
      }
      setFeedback({ type: "ok", text: "Imagem 'Fora do Ar' atualizada e aplicada ao sinal." });
      await loadInfo();
    } catch (err: any) {
      setFeedback({ type: "err", text: err?.message || "Erro ao enviar imagem." });
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const handleReset = async () => {
    setUploading(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/live/offline-slate", { method: "DELETE" });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        throw new Error(json?.error || "Falha ao restaurar imagem padrão.");
      }
      setFeedback({ type: "ok", text: "Imagem padrão restaurada com sucesso." });
      await loadInfo();
    } catch (err: any) {
      setFeedback({ type: "err", text: err?.message || "Erro ao restaurar imagem." });
    } finally {
      setUploading(false);
    }
  };

  const previewUrl = info?.imageUrl
    ? `${info.imageUrl}${info.imageUrl.includes("?") ? "&" : "?"}t=${info.updatedAt || 0}`
    : "/api/live/offline-slate/image";

  return (
    <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#252A33] pb-3">
        <div className="flex items-start gap-2.5">
          <ImageIcon className="w-4 h-4 text-rose-500 mt-0.5 shrink-0" />
          <div>
            <h3 className="text-xs uppercase tracking-wider font-bold text-slate-100 font-mono">
              Imagem Padrão "Fora do Ar"
            </h3>
            <p className="text-[11px] text-slate-400 mt-0.5">
              Exibida automaticamente pelo FFmpeg quando não há programa no ar ou em standby. Os overlays HTML continuam sobrepostos normalmente.
            </p>
          </div>
        </div>
        <span
          className={`text-[10px] font-mono uppercase shrink-0 ${
            info?.isCustom ? "text-emerald-400" : "text-slate-400"
          }`}
        >
          {info?.isCustom ? "PERSONALIZADA" : "PADRÃO"}
        </span>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-center">
        <div className="md:col-span-5">
          <div className="aspect-video w-full rounded-lg overflow-hidden border border-[#252A33] bg-[#0D0F12]">
            <img
              src={previewUrl}
              alt="Imagem Fora do Ar"
              className="w-full h-full object-cover"
            />
          </div>
        </div>

        <div className="md:col-span-7 space-y-3">
          <div className="text-[11px] text-slate-400 space-y-1">
            <p>
              Arquivo ativo:{" "}
              <span className="font-mono text-slate-200">
                {info?.filename || "public/assets/off_air.jpg"}
              </span>
            </p>
            <p>
              Você pode enviar uma nova imagem abaixo ou substituir diretamente o arquivo{" "}
              <span className="font-mono text-slate-300">data/off_air.jpg</span> (ou{" "}
              <span className="font-mono text-slate-300">public/assets/off_air.jpg</span>) nas pastas do servidor.
            </p>
          </div>

          <input
            ref={inputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleUpload(file);
            }}
          />

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={uploading}
              onClick={() => inputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-md bg-rose-600 hover:bg-rose-500 text-white cursor-pointer disabled:opacity-50"
            >
              <Upload className="w-3.5 h-3.5" />
              {uploading ? "Enviando..." : "Enviar nova imagem"}
            </button>

            {info?.isCustom && (
              <button
                type="button"
                disabled={uploading}
                onClick={() => void handleReset()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium rounded-md border border-[#252A33] bg-[#0D0F12] text-slate-200 hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Restaurar padrão
              </button>
            )}
          </div>

          {feedback && (
            <div
              className={`flex items-center gap-2 p-2.5 rounded-lg text-xs border ${
                feedback.type === "ok"
                  ? "bg-emerald-950/30 border-emerald-800/60 text-emerald-200"
                  : "bg-rose-950/40 border-rose-800/60 text-rose-200"
              }`}
            >
              {feedback.type === "ok" ? (
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
