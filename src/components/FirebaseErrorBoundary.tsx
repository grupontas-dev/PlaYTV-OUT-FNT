/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { Component, type ReactNode } from "react";
import { AlertTriangle, RotateCcw } from "lucide-react";

interface FirebaseErrorBoundaryProps {
  children: ReactNode;
}

interface FirebaseErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class FirebaseErrorBoundary extends Component<
  FirebaseErrorBoundaryProps,
  FirebaseErrorBoundaryState
> {
  declare props: Readonly<FirebaseErrorBoundaryProps>;
  public state: FirebaseErrorBoundaryState = { hasError: false, message: "" };

  constructor(props: FirebaseErrorBoundaryProps) {
    super(props);
  }

  static getDerivedStateFromError(error: Error): FirebaseErrorBoundaryState {
    let message = error?.message || "Ocorreu um erro inesperado.";
    try {
      const parsed = JSON.parse(message);
      if (parsed?.error) {
        message = `${parsed.operationType ? `[${parsed.operationType}] ` : ""}${parsed.error}`;
      }
    } catch {
      // plain error message
    }
    return { hasError: true, message };
  }

  componentDidCatch(error: Error) {
    console.error("UI ErrorBoundary:", error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-[#0D0F12] text-slate-100 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#13161B] border border-[#252A33] rounded-lg p-6 space-y-4">
            <div className="flex items-center gap-3">
              <AlertTriangle className="w-5 h-5 text-rose-500 shrink-0" />
              <h2 className="text-sm font-semibold text-slate-100">
                Falha de interface ou sincronização
              </h2>
            </div>
            <p className="text-xs text-slate-400 break-words leading-relaxed">
              {this.state.message}
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-md bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              Recarregar painel
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
