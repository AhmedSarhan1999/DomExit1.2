import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { URL } from 'node:url';
import { getConfig } from './config.js';
import { logger } from './logger.js';

try {
  dns.setDefaultResultOrder('ipv4first');
} catch {
  // ignore on runtimes without setDefaultResultOrder
}

const ipv4Lookup = (
  hostname: string,
  _options: any,
  callback: (err: NodeJS.ErrnoException | null, address: string, family: number) => void
) => {
  dns.lookup(hostname, { family: 4, all: false }, (err, address, family) => {
    callback(err, address, family || 4);
  });
};

export interface TelegramApiResponse<T = any> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
  timedOut?: boolean;
  networkError?: {
    code?: string;
    errno?: number;
    syscall?: string;
    address?: string;
    port?: number;
  };
}

export function escapeHtml(text: string): string {
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

export function isTelegramConfigured(): boolean {
  const cfg = getConfig();
  const token = cfg.TELEGRAM_BOT_TOKEN?.trim();
  return Boolean(token && !token.startsWith('[') && token.length > 20);
}

let pendingWebhookReply: any = null;

export function setPendingWebhookReply(reply: any) {
  pendingWebhookReply = reply;
}

export function popPendingWebhookReply(): any {
  const r = pendingWebhookReply;
  pendingWebhookReply = null;
  return r;
}

function makeHttpsPostRequest<T = any>(
  targetUrl: string,
  payload: Record<string, any>,
  timeoutMs = 12000
): Promise<TelegramApiResponse<T>> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: TelegramApiResponse<T>) => {
      if (!settled) {
        settled = true;
        resolve(res);
      }
    };

    try {
      const parsedUrl = new URL(targetUrl);
      const isHttps = parsedUrl.protocol === 'https:';
      const postData = JSON.stringify(payload);

      const reqOptions: https.RequestOptions & { autoSelectFamily?: boolean } = {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || (isHttps ? 443 : 80),
        path: parsedUrl.pathname + parsedUrl.search,
        method: 'POST',
        family: 4, // STRICT IPv4 - prevents hanging in dual-stack / IPv6-unrouted containers
        lookup: ipv4Lookup,
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(postData),
        },
        ...(isHttps ? { autoSelectFamily: false } : {}),
      };

      const transport = isHttps ? https : http;
      const req = transport.request(reqOptions, (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          data += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            finish(parsed);
          } catch (parseErr: any) {
            finish({ ok: false, description: `Invalid JSON response: ${parseErr.message}` });
          }
        });
      });

      req.on('timeout', () => {
        req.destroy();
        finish({
          ok: false,
          timedOut: true,
          description: `Request timed out after ${timeoutMs}ms`,
          networkError: { code: 'ETIMEDOUT', syscall: 'request' },
        });
      });

      req.on('error', (err) => {
        const e = err as NodeJS.ErrnoException & { address?: string; port?: number };
        finish({
          ok: false,
          timedOut: e.code === 'ETIMEDOUT' || e.code === 'ESOCKETTIMEDOUT',
          description: err.message,
          networkError: {
            code: e.code,
            errno: e.errno,
            syscall: e.syscall,
            address: e.address,
            port: e.port,
          },
        });
      });

      req.write(postData);
      req.end();
    } catch (err: any) {
      finish({ ok: false, description: err.message });
    }
  });
}

export async function callTelegramApi<T = any>(
  method: string,
  payload: Record<string, any> = {}
): Promise<TelegramApiResponse<T>> {
  const cfg = getConfig();
  const token = cfg.TELEGRAM_BOT_TOKEN?.trim();

  if (!token || !isTelegramConfigured()) {
    logger.warn(`Telegram API call ${method} skipped: bot not configured`, {
      event: 'TELEGRAM_NOT_CONFIGURED',
    });
    return { ok: false, description: 'Telegram bot not configured' };
  }

  const baseUrl = (cfg.TELEGRAM_API_BASE_URL?.trim() || 'https://api.telegram.org').replace(/\/+$/, '');
  const url = `${baseUrl}/bot${token}/${method}`;

  try {
    let data = await makeHttpsPostRequest<T>(url, payload, 12000);
    const isTransient =
      data.timedOut ||
      ['ETIMEDOUT', 'ESOCKETTIMEDOUT', 'ECONNRESET', 'EAI_AGAIN'].includes(
        String(data.networkError?.code || '')
      );

    if (!data.ok && isTransient) {
      logger.warn(`Telegram API ${method} transient failure, retrying once`, {
        event: 'TELEGRAM_API_RETRY',
        meta: {
          method,
          description: data.description,
          code: data.networkError?.code,
          errno: data.networkError?.errno,
          syscall: data.networkError?.syscall,
        },
      });
      data = await makeHttpsPostRequest<T>(url, payload, 12000);
    }

    if (!data.ok) {
      logger.warn(`Telegram API ${method} error: ${data.description}`, {
        event: 'TELEGRAM_API_ERROR',
        meta: {
          method,
          description: data.description,
          errorCode: data.error_code,
          timedOut: Boolean(data.timedOut),
          code: data.networkError?.code,
          errno: data.networkError?.errno,
          syscall: data.networkError?.syscall,
          address: data.networkError?.address,
          port: data.networkError?.port,
        },
      });
    }
    return data;
  } catch (err: any) {
    logger.warn(`Telegram API call ${method} failed: ${err.message}`, {
      event: 'TELEGRAM_FETCH_FAIL',
      meta: {
        method,
        error: err.message,
        code: err?.code,
        errno: err?.errno,
        syscall: err?.syscall,
      },
    });
    return { ok: false, description: err.message };
  }
}

export const telegramClient = {
  isConfigured: isTelegramConfigured,

  escape: escapeHtml,

  sendMessage: async (params: {
    chat_id: number | string;
    text: string;
    parse_mode?: 'HTML';
    reply_markup?: any;
    reply_to_message_id?: number;
  }) => {
    setPendingWebhookReply({
      method: 'sendMessage',
      chat_id: params.chat_id,
      text: params.text,
      parse_mode: params.parse_mode || 'HTML',
      reply_markup: params.reply_markup,
    });

    return await callTelegramApi('sendMessage', {
      parse_mode: 'HTML',
      ...params,
    });
  },

  editMessageText: async (params: {
    chat_id: number | string;
    message_id: number;
    text: string;
    parse_mode?: 'HTML';
    reply_markup?: any;
  }) => {
    return await callTelegramApi('editMessageText', {
      parse_mode: 'HTML',
      ...params,
    });
  },

  answerCallbackQuery: async (params: {
    callback_query_id: string;
    text?: string;
    show_alert?: boolean;
  }) => {
    return await callTelegramApi('answerCallbackQuery', params);
  },

  setWebhook: async (params: {
    url: string;
    secret_token?: string;
    allowed_updates?: string[];
  }) => {
    return await callTelegramApi('setWebhook', params);
  },

  getWebhookInfo: async () => {
    return await callTelegramApi('getWebhookInfo', {});
  },

  setMyCommands: async (params: {
    commands: Array<{ command: string; description: string }>;
  }) => {
    return await callTelegramApi('setMyCommands', params);
  },
};

export async function sendTelegramMessage(
  chatId: number | string,
  text: string,
  options: { parseMode?: 'HTML'; replyMarkup?: any } = {}
) {
  return await telegramClient.sendMessage({
    chat_id: chatId,
    text,
    parse_mode: options.parseMode || 'HTML',
    reply_markup: options.replyMarkup,
  });
}
