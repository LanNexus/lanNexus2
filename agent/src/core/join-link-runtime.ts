import { resolveScriptPath } from './script-runtime';

export function joinLinkRuntime(root: string) {
  return {
    readServerText: async (name: string) => {
      const { target } = await resolveScriptPath(root, undefined, name);
      const file = Bun.file(target);
      if (file.size > 64 * 1024) throw new Error('Server text file is too large');
      return (await file.text()).trim();
    },
    httpRequestJson: async (method: string, address: string, token: string, body: unknown) => {
      const url = new URL(address);
      if (!['http:', 'https:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
          url.username || url.password || !['GET', 'POST'].includes(method)) {
        throw new Error('HTTP Request requires a loopback URL and GET or POST');
      }
      const response = await fetch(url, {
        method, signal: AbortSignal.timeout(2500), redirect: 'error',
        headers: {
          accept: 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (!response.ok || !response.body) throw new Error('Local HTTP request failed');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let size = 0;
      let text = '';
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 256 * 1024) throw new Error('Local HTTP response is too large');
          text += decoder.decode(value, { stream: true });
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      return JSON.parse(text + decoder.decode());
    },
    jsonTextAtPath: (value: unknown, path: string) => {
      for (const key of path.split('.')) {
        if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) {
          throw new Error('JSON path was not found');
        }
        value = (value as Record<string, unknown>)[key];
      }
      if (typeof value !== 'string') throw new Error('JSON path does not contain text');
      return value;
    },
    serverJoinLinkResult: (link: string) => {
      if (typeof link !== 'string' || link.length > 2048 || !/^[a-z][a-z\d+.-]*:\/\/[^\s\u0000-\u001f\u007f]+$/i.test(link)) {
        throw new Error('Query did not return a join link');
      }
      return link;
    },
  };
}
