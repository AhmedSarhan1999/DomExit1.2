import React from 'react';
import { AlertTriangle, Home, RotateCcw, Loader2 } from 'lucide-react';
import { attemptChunkReloadOnce, isChunkLoadError } from '../../utils/lazyWithRetry';

interface AppErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string;
}

interface AppErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  autoReloading: boolean;
}

/**
 * Global React error boundary preventing unrecovered white-screen crashes.
 */
export class AppErrorBoundary extends React.Component<
  AppErrorBoundaryProps,
  AppErrorBoundaryState
> {
  public state: AppErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    autoReloading: false,
  };

  public componentDidUpdate(prevProps: AppErrorBoundaryProps): void {
    if (this.state.hasError && this.props.resetKey !== prevProps.resetKey) {
      this.setState({ hasError: false, errorMessage: '', autoReloading: false });
    }
  }

  public static getDerivedStateFromError(error: Error): Partial<AppErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Непредвиденная ошибка интерфейса',
    };
  }

  public componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error('[AppErrorBoundary] Uncaught UI error:', error, errorInfo);
    if (isChunkLoadError(error) && attemptChunkReloadOnce()) {
      this.setState({ autoReloading: true });
    }
  }

  private handleReload = (): void => {
    window.location.reload();
  };

  private handleGoHome = (): void => {
    window.location.href = '/';
  };

  public render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const isEn =
      typeof window !== 'undefined' &&
      (localStorage.getItem('domexit_lang') === 'en' ||
        localStorage.getItem('domexit_language') === 'en');

    if (this.state.autoReloading) {
      return (
        <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 font-sans text-slate-900">
          <div className="flex flex-col items-center space-y-3 text-center">
            <Loader2 className="w-8 h-8 text-emerald-600 animate-spin" />
            <p className="text-sm font-semibold text-slate-700">
              {isEn ? 'Updating platform version...' : 'Обновление версии платформы...'}
            </p>
          </div>
        </div>
      );
    }

    const isChunkError = isChunkLoadError(this.state.errorMessage || '');

    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6 font-sans text-slate-900">
        <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl shadow-lg p-7 text-center space-y-5">
          <div className="mx-auto w-14 h-14 rounded-2xl bg-red-50 border border-red-100 flex items-center justify-center text-red-600">
            <AlertTriangle className="w-7 h-7" />
          </div>

          <div className="space-y-2">
            <h1 className="text-xl font-bold text-slate-900">
              {isChunkError
                ? isEn
                  ? 'Platform Update Available'
                  : 'Доступно обновление платформы'
                : isEn
                ? 'Interface Error Occurred'
                : 'Произошла ошибка интерфейса'}
            </h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              {isChunkError
                ? isEn
                  ? 'Could not load a page module after an update. Click "Reload page" to load the latest version.'
                  : 'Не удалось загрузить модуль страницы после обновления. Нажмите «Обновить страницу», чтобы подтянуть актуальную версию.'
                : isEn
                ? 'Some data could not be displayed properly. Please reload the page or return to the home page.'
                : 'Часть данных не удалось отобразить корректно. Обновите страницу или вернитесь на главную.'}
            </p>
            {this.state.errorMessage && !isChunkError && (
              <p className="text-xs font-mono text-red-700 bg-red-50/70 border border-red-100 rounded-lg px-3 py-2 break-words">
                {this.state.errorMessage}
              </p>
            )}
          </div>

          <div className="flex flex-col sm:flex-row gap-2.5 pt-1">
            <button
              type="button"
              onClick={this.handleReload}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-sm font-semibold transition-colors"
            >
              <RotateCcw className="w-4 h-4" />
              {isEn ? 'Reload page' : 'Обновить страницу'}
            </button>
            <button
              type="button"
              onClick={this.handleGoHome}
              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-sm font-semibold transition-colors"
            >
              <Home className="w-4 h-4" />
              {isEn ? 'Go home' : 'Вернуться на главную'}
            </button>
          </div>
        </div>
      </div>
    );
  }
}
