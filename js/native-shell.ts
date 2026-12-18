/** True when running inside the Capacitor Android APK (local-only product build). */
export function isAndroidNative(): boolean {
    try {
        const cap = (
            window as unknown as {
                Capacitor?: { isNativePlatform?: () => boolean; getPlatform?: () => string };
            }
        ).Capacitor;
        return !!cap?.isNativePlatform?.() && cap.getPlatform?.() === 'android';
    } catch {
        return false;
    }
}

/** Monochrome cloud accounts / sync are disabled on Android native. */
export function isLocalOnlyShell(): boolean {
    return isAndroidNative() || !!(window as unknown as { __LOCAL_ONLY_SHELL__?: boolean }).__LOCAL_ONLY_SHELL__;
}