import express, { type RequestHandler } from 'express';
import { CONFIG_CONTENT_JSON_MAX_BYTES } from '@/modules/servers/servers.config-content-limits';

/** Mounted only after authentication and admin authorization, before global parsers. */
export function createConfigContentParser(): RequestHandler {
  const parse = express.json({ limit: CONFIG_CONTENT_JSON_MAX_BYTES, strict: true, inflate: false });
  let active = 0;
  return (req, res, next) => {
    if (!req.is('application/json')) {
      res.status(415).json({ message: 'Config content requires application/json', code: 'UNSUPPORTED_MEDIA_TYPE' });
      return;
    }
    // Bound simultaneous large request buffers, including slow incoming bodies.
    if (active >= 2) {
      res.setHeader('Retry-After', '1');
      res.status(503).json({ message: 'Config editor is busy; retry shortly', code: 'SERVICE_UNAVAILABLE' });
      return;
    }
    active += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      active -= 1;
      res.off('finish', release);
      res.off('close', release);
    };
    res.once('finish', release);
    res.once('close', release);
    parse(req, res, (error?: unknown) => {
      if (!error) {
        next();
        return;
      }
      // Never forward body-parser errors: they can include the submitted body.
      const type = (error as { type?: string }).type;
      if (type === 'entity.too.large') {
        res.status(413).json({ message: 'Config JSON body exceeds the request limit', code: 'PAYLOAD_TOO_LARGE' });
      } else if (type === 'encoding.unsupported' || type === 'charset.unsupported') {
        res.status(415).json({ message: 'Unsupported config request encoding', code: 'UNSUPPORTED_MEDIA_TYPE' });
      } else {
        res.status(400).json({ message: 'Malformed config JSON body', code: 'BAD_REQUEST' });
      }
    });
  };
}
