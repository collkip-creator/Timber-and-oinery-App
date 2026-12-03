import React from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, ErrorBoundaryState> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const raw = error instanceof Error ? error.message : String(error || 'Unexpected error');
    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
      if (parsed && parsed.error) {
        return {
          hasError: true,
          message: `Cloud Sync error (${parsed.operationType || 'operation'} on ${parsed.path || 'cloud'}): ${parsed.error}`,
        };
      }
    } catch {
      // plain error message
    }
    return { hasError: true, message: raw };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-2.5 text-red-700 font-semibold text-sm">
              <AlertTriangle className="w-5 h-5 shrink-0" />
              <span>Workspace Error Recovery</span>
            </div>
            <p className="text-xs text-slate-700 leading-relaxed break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '' })}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-medium rounded-lg cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" />
              <span>Resume Workspace</span>
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
