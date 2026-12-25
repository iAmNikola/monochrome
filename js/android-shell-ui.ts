import { isAndroidNative } from './native-shell';
import { androidAutoCacheEnabled, setAndroidAutoCacheEnabled } from './android-library';
import { convertsLosslessDownloads } from './offline.js';

const ANDROID_STREAMING_NOTE =
    'On this Android app, catalog streams play through the built-in player without Web Audio effects. Volume and replay gain still apply. Equalizer, crossfade, and visualizers apply on desktop/web or for some local files.';

function setDescription(controlId: string, text: string) {
    const control = document.getElementById(controlId);
    const item = control?.closest('.setting-item');
    const desc = item?.querySelector('.description');
    if (desc) desc.textContent = text;
}

function disableControl(controlId: string) {
    const control = document.getElementById(controlId) as HTMLInputElement | HTMLSelectElement | null;
    if (!control) return;
    control.disabled = true;
    if (control instanceof HTMLInputElement && control.type === 'checkbox') {
        control.checked = false;
    }
}

function hideSettingItem(controlId: string) {
    const control = document.getElementById(controlId);
    const item = control?.closest('.setting-item');
    if (item instanceof HTMLElement) item.style.display = 'none';
}

function bindToggle(id: string, checked: boolean, onChange: (checked: boolean) => void) {
    const toggle = document.getElementById(id) as HTMLInputElement | null;
    if (!toggle) return;
    toggle.checked = checked;
    toggle.addEventListener('change', () => onChange(toggle.checked));
}

function setUpDownloadSettings() {
    document.querySelectorAll<HTMLElement>('[data-android-only]').forEach((el) => {
        el.style.display = '';
    });
    bindToggle('offline-convert-toggle', convertsLosslessDownloads(), (on) =>
        localStorage.setItem('offline-convert-lossless', String(on))
    );
    bindToggle('android-auto-cache-toggle', androidAutoCacheEnabled(), setAndroidAutoCacheEnabled);

    // Files always go to the shared Music folder here, so the desktop save options do nothing.
    hideSettingItem('bulk-download-method');
    const saveFile = document.querySelector('#context-menu li[data-action="download"]');
    if (saveFile) saveFile.textContent = 'Save file to Music folder';
}

/** Android-only UI clarity: keep features in the build, explain what works on device. */
export function improveAndroidShellUi() {
    if (!isAndroidNative()) return;

    setUpDownloadSettings();

    disableControl('crossfade-toggle');
    disableControl('crossfade-duration');
    setDescription(
        'crossfade-toggle',
        'Crossfade needs the desktop Web Audio path. It is turned off on Android so playback stays reliable.'
    );

    disableControl('connect-toggle');
    hideSettingItem('connect-device-name');
    setDescription(
        'connect-toggle',
        'Monochrome cloud sync needs a signed-in account. The Android app is local-first (Last.fm is under Scrobbling).'
    );

    setDescription(
        'streaming-quality-setting',
        'High (AAC) is recommended on Android. Lossless (FLAC) often fails in the mobile player.'
    );

    const eqToggle = document.getElementById('equalizer-enabled-toggle') as HTMLInputElement | null;
    const eqGroup = document.getElementById('equalizer-container')?.closest('.settings-group');
    if (eqGroup && !document.getElementById('android-streaming-audio-note')) {
        const note = document.createElement('p');
        note.id = 'android-streaming-audio-note';
        note.className = 'setting-item';
        note.style.cssText =
            'font-size:0.85rem;color:var(--muted-foreground);line-height:1.45;padding:0.5rem 0;margin:0;list-style:none';
        note.textContent = ANDROID_STREAMING_NOTE;
        const title = eqGroup.querySelector('.settings-group-title');
        title?.insertAdjacentElement('afterend', note);
    }
    if (eqToggle?.checked) {
        eqToggle.dispatchEvent(new Event('change', { bubbles: true }));
    }

    const visualizerSensitivity = document.getElementById('visualizer-sensitivity-slider');
    if (visualizerSensitivity) {
        setDescription(
            'visualizer-sensitivity-slider',
            'Visualizer needs Web Audio analysis; limited on Android for streamed tracks.'
        );
    }
}
