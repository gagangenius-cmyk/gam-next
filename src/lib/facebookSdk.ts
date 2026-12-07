// Browser-only loader for the Facebook JavaScript SDK, shared by the admin cards
// that start a Facebook login (WhatsApp Embedded Signup, Meta Lead Ads reconnect).

export type FbLoginResponse = {
  status?: string;
  authResponse?: { code?: string; accessToken?: string; grantedScopes?: string } | null;
};

export type FbSdk = {
  init: (options: Record<string, unknown>) => void;
  login: (callback: (response: FbLoginResponse) => void, options: Record<string, unknown>) => void;
};

declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

const SDK_URL = 'https://connect.facebook.net/en_US/sdk.js';

export function loadFacebookSdk(appId: string, version: string): Promise<FbSdk> {
  return new Promise((resolve, reject) => {
    const init = () => {
      if (!window.FB) return reject(new Error('Facebook SDK did not load'));
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB);
    };
    if (window.FB) return init();
    window.fbAsyncInit = init;
    const script = document.createElement('script');
    script.src = SDK_URL;
    script.async = true;
    script.defer = true;
    script.crossOrigin = 'anonymous';
    script.onerror = () => reject(new Error('Could not load the Facebook SDK (blocked by an ad blocker?)'));
    document.body.appendChild(script);
  });
}
