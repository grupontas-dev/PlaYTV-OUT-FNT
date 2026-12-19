/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from "react";
import {
  Cloud,
  CloudUpload,
  CloudDownload,
  LogIn,
  LogOut,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
} from "lucide-react";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  writeBatch,
  setDoc,
} from "firebase/firestore";
import {
  db,
  FIREBASE_DATABASE_ID,
  FIREBASE_PROJECT_ID,
  handleFirestoreError,
  OperationType,
} from "../firebase.js";
import { useFirebaseAuth } from "./FirebaseAuthContext.js";

interface CloudSyncPanelProps {
  onRestored?: () => void;
}

interface CloudMeta {
  ownerId: string;
  stationName: string;
  lastSyncAt: number;
  appVersion: string;
  counts: Record<string, number>;
}

const SYNC_COLLECTIONS = [
  { key: "contents", label: "Conteúdos", jsonKey: "contents" },
  { key: "assets", label: "Vinhetas/Comerciais", jsonKey: "assets" },
  { key: "overlays", label: "Overlays HTML", jsonKey: "customOverlays" },
  { key: "playlists", label: "Playlists", jsonKey: "playlists" },
  { key: "series", label: "Séries", jsonKey: "series" },
  { key: "programSchedules", label: "Grades", jsonKey: "programSchedules" },
  { key: "schedules", label: "Fila Atual", jsonKey: "schedules" },
  { key: "folders", label: "Pastas", jsonKey: "folders" },
] as const;

function sanitizeDocId(raw: unknown, fallbackIndex: number): string {
  const cleaned = String(raw || `item_${fallbackIndex}`)
    .trim()
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .slice(0, 120);
  return cleaned || `item_${fallbackIndex}`;
}

function getRecordTitle(item: any, fallback: string): string {
  const candidate = item?.title || item?.name || item?.contentTitle || fallback;
  return String(candidate).slice(0, 290);
}

function stripSecrets(configObj: Record<string, any>) {
  const clone = { ...configObj };
  delete clone.operatorPin;
  delete clone.obsPassword;
  delete clone.tmdbApiKey;
  delete clone.realDebridApiKey;
  delete clone.geminiApiKey;
  return clone;
}

export default function CloudSyncPanel({ onRestored }: CloudSyncPanelProps) {
  const { user, authReady, signingIn, authError, signInWithGoogle, signOutUser } =
    useFirebaseAuth();

  const [cloudMeta, setCloudMeta] = useState<CloudMeta | null>(null);
  const [loadingMeta, setLoadingMeta] = useState(false);
  const [syncing, setSyncing] = useState<"push" | "pull" | null>(null);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const loadCloudMeta = useCallback(async () => {
    if (!user) {
      setCloudMeta(null);
      return;
    }
    const metaPath = `users/${user.uid}/meta/sync`;
    setLoadingMeta(true);
    try {
      const snap = await getDoc(doc(db, "users", user.uid, "meta", "sync"));
      setCloudMeta(snap.exists() ? (snap.data() as CloudMeta) : null);
    } catch (err) {
      setFeedback({
        type: "err",
        text: "Não foi possível ler os metadados da nuvem. Verifique se as regras foram publicadas.",
      });
      try {
        handleFirestoreError(err, OperationType.GET, metaPath);
      } catch {
        // already logged
      }
    } finally {
      setLoadingMeta(false);
    }
  }, [user]);

  useEffect(() => {
    void loadCloudMeta();
  }, [loadCloudMeta]);

  const handlePushToCloud = async () => {
    if (!user) return;
    setSyncing("push");
    setFeedback(null);

    try {
      const exportRes = await fetch("/api/backup/export");
      if (!exportRes.ok) {
        throw new Error("Falha ao ler banco local do servidor.");
      }
      const localDb = await exportRes.json();
      const now = Date.now();
      const versionStr =
        typeof __APP_BUILD_VERSION__ !== "undefined" ? __APP_BUILD_VERSION__ : "dev";

      // 1. Save config
      const rawConfig = localDb.config && typeof localDb.config === "object" ? localDb.config : {};
      const configToSave = includeSecrets ? rawConfig : stripSecrets(rawConfig);
      const stationName = String(rawConfig.stationName || "FPlayout TV").slice(0, 120);
      const configJson = JSON.stringify(configToSave);
      if (configJson.length > 98000) {
        throw new Error("Configuração excede o limite de 98 KB para sincronização.");
      }

      const configPath = `users/${user.uid}/config/main`;
      try {
        await setDoc(doc(db, "users", user.uid, "config", "main"), {
          ownerId: user.uid,
          stationName,
          updatedAt: now,
          dataJson: configJson,
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, configPath);
      }

      // 2. Mirror collections in batches
      const counts: Record<string, number> = {};
      let skippedOversized = 0;

      for (const colDef of SYNC_COLLECTIONS) {
        const items: any[] = Array.isArray(localDb[colDef.jsonKey])
          ? localDb[colDef.jsonKey]
          : [];
        const colRef = collection(db, "users", user.uid, colDef.key);
        const colPath = `users/${user.uid}/${colDef.key}`;

        let existingIds: string[] = [];
        try {
          const existingSnap = await getDocs(colRef);
          existingIds = existingSnap.docs.map((d) => d.id);
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, colPath);
        }

        const keptIds = new Set<string>();
        const ops: Array<{ type: "set"; id: string; payload: any } | { type: "delete"; id: string }> = [];

        items.forEach((item, idx) => {
          const docId = sanitizeDocId(item?.id, idx);
          if (keptIds.has(docId)) return;
          const dataJson = JSON.stringify(item);
          if (dataJson.length > 245000) {
            skippedOversized += 1;
            return;
          }
          keptIds.add(docId);
          ops.push({
            type: "set",
            id: docId,
            payload: {
              id: docId,
              ownerId: user.uid,
              title: getRecordTitle(item, docId),
              updatedAt: now,
              dataJson,
            },
          });
        });

        for (const oldId of existingIds) {
          if (!keptIds.has(oldId)) {
            ops.push({ type: "delete", id: oldId });
          }
        }

        for (let i = 0; i < ops.length; i += 350) {
          const chunk = ops.slice(i, i + 350);
          const batch = writeBatch(db);
          for (const op of chunk) {
            const ref = doc(db, "users", user.uid, colDef.key, op.id);
            if (op.type === "set") {
              batch.set(ref, op.payload);
            } else {
              batch.delete(ref);
            }
          }
          try {
            await batch.commit();
          } catch (err) {
            handleFirestoreError(err, OperationType.WRITE, colPath);
          }
        }

        counts[colDef.key] = keptIds.size;
      }

      // 3. Save summary metadata
      const meta: CloudMeta = {
        ownerId: user.uid,
        stationName,
        lastSyncAt: now,
        appVersion: String(versionStr).slice(0, 60),
        counts,
      };
      const metaPath = `users/${user.uid}/meta/sync`;
      try {
        await setDoc(doc(db, "users", user.uid, "meta", "sync"), meta);
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, metaPath);
      }

      setCloudMeta(meta);
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      setFeedback({
        type: "ok",
        text:
          skippedOversized > 0
            ? `Sincronização concluída (${total} itens enviados; ${skippedOversized} item(ns) acima de 245 KB ignorados).`
            : `Backup enviado para o Firebase (${total} itens + configurações).`,
      });
    } catch (err: any) {
      let msg = err?.message || "Erro ao sincronizar com o Firebase.";
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {}
      setFeedback({ type: "err", text: msg });
    } finally {
      setSyncing(null);
    }
  };

  const handlePullFromCloud = async () => {
    if (!user) return;
    setSyncing("pull");
    setFeedback(null);

    try {
      const exportRes = await fetch("/api/backup/export");
      const currentLocal = exportRes.ok ? await exportRes.json() : {};

      const cfgPath = `users/${user.uid}/config/main`;
      let cloudConfig: Record<string, any> | null = null;
      try {
        const cfgSnap = await getDoc(doc(db, "users", user.uid, "config", "main"));
        if (cfgSnap.exists()) {
          const raw = cfgSnap.data()?.dataJson;
          if (typeof raw === "string") cloudConfig = JSON.parse(raw);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, cfgPath);
      }

      const restored: Record<string, any> = {
        ...currentLocal,
        config: cloudConfig
          ? { ...(currentLocal.config || {}), ...cloudConfig }
          : currentLocal.config || {},
      };

      let totalRestored = 0;
      for (const colDef of SYNC_COLLECTIONS) {
        const colPath = `users/${user.uid}/${colDef.key}`;
        let docsData: any[] = [];
        try {
          const snap = await getDocs(collection(db, "users", user.uid, colDef.key));
          docsData = snap.docs
            .map((d) => {
              const raw = d.data()?.dataJson;
              if (typeof raw !== "string") return null;
              try {
                return JSON.parse(raw);
              } catch {
                return null;
              }
            })
            .filter(Boolean);
        } catch (err) {
          handleFirestoreError(err, OperationType.LIST, colPath);
        }
        restored[colDef.jsonKey] = docsData;
        totalRestored += docsData.length;
      }

      if (!cloudConfig && totalRestored === 0) {
        setFeedback({
          type: "err",
          text: "Nenhum backup encontrado na sua conta Firebase ainda.",
        });
        return;
      }

      const importRes = await fetch("/api/backup/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(restored),
      });
      if (!importRes.ok) {
        const body = await importRes.json().catch(() => ({}));
        throw new Error(body?.error || "Falha ao aplicar restauração no servidor local.");
      }

      setFeedback({
        type: "ok",
        text: `Dados restaurados da nuvem (${totalRestored} registros + configurações).`,
      });
      onRestored?.();
    } catch (err: any) {
      let msg = err?.message || "Erro ao restaurar da nuvem.";
      try {
        const parsed = JSON.parse(msg);
        if (parsed?.error) msg = parsed.error;
      } catch {}
      setFeedback({ type: "err", text: msg });
    } finally {
      setSyncing(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header & Auth Card */}
      <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#252A33] pb-4">
          <div className="flex items-start gap-3">
            <Cloud className="w-5 h-5 text-rose-500 mt-0.5 shrink-0" />
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Banco de Dados em Nuvem (Firebase Firestore)
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Salve e restaure configurações, catálogo de mídias, playlists, grades e overlays HTML de forma privada na sua conta Google.
              </p>
            </div>
          </div>

          {!authReady ? (
            <span className="text-xs text-slate-500">Verificando sessão...</span>
          ) : user ? (
            <button
              type="button"
              onClick={() => void signOutUser()}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#252A33] bg-[#0D0F12] text-slate-200 hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sair
            </button>
          ) : (
            <button
              type="button"
              disabled={signingIn}
              onClick={() => void signInWithGoogle()}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-rose-600 hover:bg-rose-500 text-white cursor-pointer disabled:opacity-50 shrink-0"
            >
              <LogIn className="w-3.5 h-3.5" />
              {signingIn ? "Conectando..." : "Entrar com Google"}
            </button>
          )}
        </div>

        {authError && (
          <div className="flex items-center gap-2 p-3 rounded-lg bg-rose-950/40 border border-rose-800/60 text-xs text-rose-200">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{authError}</span>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
          <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg p-3">
            <span className="text-[10px] uppercase tracking-wider text-slate-500 block">
              Projeto Firebase
            </span>
            <span className="font-mono text-slate-200 mt-1 block truncate">
              {FIREBASE_PROJECT_ID}
            </span>
          </div>
          <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg p-3">
            <span className="text-[10px] uppercase tracking-wider text-slate-500 block">
              Banco Firestore
            </span>
            <span className="font-mono text-slate-200 mt-1 block truncate" title={FIREBASE_DATABASE_ID}>
              {FIREBASE_DATABASE_ID}
            </span>
          </div>
          <div className="bg-[#0D0F12] border border-[#252A33] rounded-lg p-3">
            <span className="text-[10px] uppercase tracking-wider text-slate-500 block">
              Conta Conectada
            </span>
            {user ? (
              <div className="flex items-center gap-2 mt-1">
                {user.photoURL && (
                  <img
                    src={user.photoURL}
                    alt={user.displayName || "Usuário"}
                    className="w-4 h-4 rounded-full"
                    referrerPolicy="no-referrer"
                  />
                )}
                <span className="text-emerald-400 font-medium truncate">
                  {user.email || user.displayName}
                </span>
              </div>
            ) : (
              <span className="text-slate-500 mt-1 block">Não conectado</span>
            )}
          </div>
        </div>
      </div>

      {/* Sync Actions */}
      {user && (
        <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-xs text-slate-300">
              <ShieldCheck className="w-4 h-4 text-emerald-500" />
              <span>
                Dados isolados na sua conta ({user.email}) com regras de segurança por proprietário.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void loadCloudMeta()}
              disabled={loadingMeta}
              className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 cursor-pointer self-start sm:self-auto"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMeta ? "animate-spin" : ""}`} />
              Atualizar resumo
            </button>
          </div>

          <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer bg-[#0D0F12] border border-[#252A33] rounded-lg px-3 py-2.5">
            <input
              type="checkbox"
              checked={includeSecrets}
              onChange={(e) => setIncludeSecrets(e.target.checked)}
              className="w-4 h-4 accent-rose-600 rounded cursor-pointer"
            />
            <span>
              Incluir chaves e senhas locais (TMDB, Real-Debrid, Gemini, senha OBS e PIN do operador) no backup da nuvem
            </span>
          </label>

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={syncing !== null}
              onClick={() => void handlePushToCloud()}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-md bg-rose-600 hover:bg-rose-500 text-white cursor-pointer disabled:opacity-50"
            >
              <CloudUpload className="w-4 h-4" />
              {syncing === "push" ? "Enviando para nuvem..." : "Salvar tudo na nuvem"}
            </button>

            <button
              type="button"
              disabled={syncing !== null}
              onClick={() => void handlePullFromCloud()}
              className="inline-flex items-center gap-2 px-4 py-2.5 text-xs font-semibold rounded-md border border-[#252A33] bg-[#0D0F12] hover:bg-slate-800 text-slate-100 cursor-pointer disabled:opacity-50"
            >
              <CloudDownload className="w-4 h-4" />
              {syncing === "pull" ? "Restaurando..." : "Restaurar da nuvem"}
            </button>
          </div>

          {feedback && (
            <div
              className={`flex items-center gap-2 p-3 rounded-lg text-xs border ${
                feedback.type === "ok"
                  ? "bg-emerald-950/30 border-emerald-800/60 text-emerald-200"
                  : "bg-rose-950/40 border-rose-800/60 text-rose-200"
              }`}
            >
              {feedback.type === "ok" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              )}
              <span>{feedback.text}</span>
            </div>
          )}

          {/* Cloud Summary Counts */}
          <div className="border-t border-[#252A33] pt-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-slate-400">Último backup na nuvem</span>
              <span className="font-mono text-slate-200">
                {cloudMeta?.lastSyncAt
                  ? new Date(cloudMeta.lastSyncAt).toLocaleString("pt-BR")
                  : "Nenhum envio realizado"}
              </span>
            </div>

            {cloudMeta && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {SYNC_COLLECTIONS.map((col) => (
                  <div
                    key={col.key}
                    className="bg-[#0D0F12] border border-[#252A33] rounded-md px-3 py-2 flex items-center justify-between text-xs"
                  >
                    <span className="text-slate-400 truncate pr-2">{col.label}</span>
                    <span className="font-mono font-semibold text-slate-100">
                      {cloudMeta.counts?.[col.key] ?? 0}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {!user && authReady && (
        <div className="bg-[#13161B] border border-[#252A33] rounded-xl p-6 text-center space-y-2">
          <p className="text-xs text-slate-300">
            Conecte sua conta Google acima para salvar e restaurar seus arquivos de configuração, biblioteca, overlays e grades no Firebase.
          </p>
          <p className="text-[11px] text-slate-500">
            Arquivos de vídeo locais permanecem no seu servidor; os metadados, caminhos, configurações e templates HTML ficam salvos na nuvem.
          </p>
        </div>
      )}
    </div>
  );
}
