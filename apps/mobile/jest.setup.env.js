// Environment for the test run: mock mode with a deterministic, allow-listed API host.
process.env.EXPO_PUBLIC_WM_MOCK = '1';
process.env.EXPO_PUBLIC_WM_API_BASE_URL = 'https://api.watchman.test';
process.env.EXPO_PUBLIC_WM_API_HOST_ALLOWLIST = 'api.watchman.test';
process.env.EXPO_PUBLIC_WM_MEDIA_HOST_ALLOWLIST = 'media.watchman.test,api.watchman.test';
