import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
    appId: 'st.monochrome.app',
    appName: 'Monochrome',
    webDir: 'dist',
    android: {
        allowMixedContent: true,
        backgroundColor: '#000000',
    },
    server: {
        // Bundled assets; no live reload in release builds.
        androidScheme: 'https',
    },
    plugins: {
        CapacitorHttp: {
            enabled: true,
        },
    },
};

export default config;