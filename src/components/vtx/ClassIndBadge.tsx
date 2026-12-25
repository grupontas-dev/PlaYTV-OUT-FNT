/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from "react";

interface ClassIndBadgeProps {
  rating?: string | number | null;
  size?: "sm" | "md";
  className?: string;
}

const RATING_STYLE_MAP: Record<string, { label: string; classes: string; title: string }> = {
  L: {
    label: "L",
    classes: "bg-emerald-600 text-white border-emerald-400/40",
    title: "Classificação Livre",
  },
  "0": {
    label: "L",
    classes: "bg-emerald-600 text-white border-emerald-400/40",
    title: "Classificação Livre",
  },
  "10": {
    label: "10",
    classes: "bg-sky-600 text-white border-sky-400/40",
    title: "Não recomendado para menores de 10 anos",
  },
  "12": {
    label: "12",
    classes: "bg-amber-400 text-neutral-950 border-amber-200/50",
    title: "Não recomendado para menores de 12 anos",
  },
  "14": {
    label: "14",
    classes: "bg-orange-500 text-white border-orange-300/40",
    title: "Não recomendado para menores de 14 anos",
  },
  "16": {
    label: "16",
    classes: "bg-rose-600 text-white border-rose-400/40",
    title: "Não recomendado para menores de 16 anos",
  },
  "18": {
    label: "18",
    classes: "bg-neutral-950 text-white border-rose-500/80",
    title: "Não recomendado para menores de 18 anos",
  },
};

export function normalizeClassInd(rating?: string | number | null): string {
  const raw = String(rating ?? "").trim().toUpperCase();
  if (!raw) return "";
  if (raw === "LIVRE" || raw === "L" || raw === "0") return "L";
  const match = raw.match(/10|12|14|16|18/);
  return match ? match[0] : "";
}

export default function ClassIndBadge({ rating, size = "sm", className = "" }: ClassIndBadgeProps) {
  const key = normalizeClassInd(rating);
  if (!key) return null;
  const info = RATING_STYLE_MAP[key];
  if (!info) return null;

  const sizeClass =
    size === "md"
      ? "w-7 h-7 text-xs rounded-[5px]"
      : "w-6 h-6 text-[11px] rounded-[4px]";

  return (
    <span
      title={info.title}
      aria-label={info.title}
      className={`inline-flex items-center justify-center font-bold font-sans leading-none border shadow-md shrink-0 select-none ${sizeClass} ${info.classes} ${className}`}
    >
      {info.label}
    </span>
  );
}
