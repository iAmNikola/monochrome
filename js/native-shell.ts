type CapacitorLike = {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
};

function capacitor(): CapacitorLike | undefined {
    try {
        return (window as unknown as { Capacitor?: CapacitorLike }).Capacitor;
    } catch {
        return undefined;
    }
}

/** True when running inside the Capacitor Android APK (local-only product build). */
export function isAndroidNative(): boolean {
    const cap = capacitor();
    return !!cap?.isNativePlatform?.() && cap.getPlatform?.() === 'android';
}

/** Capacitor iOS shell (playback plugin may need manual Xcode setup). */
export function isCapacitorIos(): boolean {
    const cap = capacitor();
    return !!cap?.isNativePlatform?.() && cap.getPlatform?.() === 'ios';
}

/** Monochrome cloud accounts / sync are disabled on Android native. */
export function isLocalOnlyShell(): boolean {
    return isAndroidNative() || !!(window as unknown as { __LOCAL_ONLY_SHELL__?: boolean }).__LOCAL_ONLY_SHELL__;
}