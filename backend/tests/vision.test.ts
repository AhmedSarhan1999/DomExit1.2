import test from 'node:test';
import assert from 'node:assert/strict';
import {
  OCR_MULTIPAGE_PARSE_ERROR_RU,
  extractBalancedJsonValues,
  extractPagesFromVisionChunks,
  formatOcrUserError,
  parseVisionPagesFromRawResponse,
  parseVisionResponseChunks,
} from '../src/modules/legal-core/yandexVisionOcrClient.js';
import { parseStructuredGptJson } from '../src/modules/legal-core/yandexGptClient.js';

function makeVisionChunk(page: number | string, text: string) {
  return {
    result: {
      page,
      textAnnotation: {
        width: '1240',
        height: '1754',
        blocks: [
          {
            lines: [{ text }],
          },
        ],
      },
    },
  };
}

test('parses 3-page NDJSON PDF Vision response without Unexpected non-whitespace character error', () => {
  const page1 = JSON.stringify(makeVisionChunk(1, 'Договор ДДУ № 123, стр. 1'));
  const page2 = JSON.stringify(makeVisionChunk(2, 'Цена договора 12 500 000 руб., стр. 2'));
  const page3 = JSON.stringify(makeVisionChunk(3, 'Подписи и печать Росреестра, стр. 3'));

  // Reproduces concatenated JSON blocks separated by newlines (line 2 column 1)
  const rawMultipagePayload = `${page1}\n${page2}\n${page3}`;

  const parsed = parseVisionPagesFromRawResponse(rawMultipagePayload, 15);
  assert.equal(parsed.completed, true);
  assert.equal(parsed.chunksCount, 3);
  assert.equal(parsed.pages.length, 3);
  assert.deepEqual(
    parsed.pages.map((p) => p.pageNumber),
    [1, 2, 3]
  );
  assert.match(parsed.pages[0].fullText, /Договор ДДУ/);
  assert.match(parsed.pages[1].fullText, /12 500 000/);
  assert.match(parsed.pages[2].fullText, /Росреестра/);
});

test('handles 0-based page numbers in multi-page Vision NDJSON without duplicate page 1', () => {
  const raw = [
    JSON.stringify(makeVisionChunk('0', 'Страница 1')),
    JSON.stringify(makeVisionChunk('1', 'Страница 2')),
    JSON.stringify(makeVisionChunk('2', 'Страница 3')),
  ].join('\n');

  const chunks = parseVisionResponseChunks(raw);
  const extracted = extractPagesFromVisionChunks(chunks, 15);

  assert.equal(extracted.completed, true);
  assert.equal(extracted.pages.length, 3);
  assert.deepEqual(
    extracted.pages.map((p) => p.pageNumber),
    [1, 2, 3]
  );
  assert.equal(extracted.pages[0].fullText, 'Страница 1');
  assert.equal(extracted.pages[2].fullText, 'Страница 3');
});

test('extracts concatenated JSON blocks without newlines and pretty-printed multi-line JSON blocks', () => {
  const c1 = JSON.stringify(makeVisionChunk(1, 'Page A'));
  const c2 = JSON.stringify(makeVisionChunk(2, 'Page B'), null, 2);
  const combined = `\uFEFF${c1}${c2}\nTRAILING_NON_JSON_LOG_LINE`;

  const extracted = parseVisionPagesFromRawResponse(combined, 15);
  assert.equal(extracted.completed, true);
  assert.equal(extracted.pages.length, 2);
  assert.equal(extracted.pages[0].fullText, 'Page A');
  assert.equal(extracted.pages[1].fullText, 'Page B');
});

test('extractBalancedJsonValues handles strings containing braces and escapes', () => {
  const raw =
    '{"result":{"page":1,"textAnnotation":{"fullText":"Текст с {фигурными} скобками и \\"кавычками\\""}}}\n' +
    '{"result":{"page":2,"textAnnotation":{"fullText":"Вторая страница"}}} trailing text';

  const values = extractBalancedJsonValues(raw);
  assert.equal(values.length, 2);
  assert.equal(values[0].result.textAnnotation.fullText, 'Текст с {фигурными} скобками и "кавычками"');
  assert.equal(values[1].result.textAnnotation.fullText, 'Вторая страница');
});

test('returns localized Russian error when response is completely unparseable', () => {
  assert.throws(
    () => parseVisionPagesFromRawResponse('NOT_JSON_AT_ALL >>> garbage', 15),
    (err: any) => err instanceof Error && err.message === OCR_MULTIPAGE_PARSE_ERROR_RU
  );

  const rawSyntaxErr = new SyntaxError('Unexpected non-whitespace character after JSON at position 3666 (line 2 column 1)');
  assert.equal(formatOcrUserError(rawSyntaxErr), OCR_MULTIPAGE_PARSE_ERROR_RU);
});

test('parseStructuredGptJson extracts first balanced JSON object when GPT appends trailing text or extra JSON', () => {
  const gptResponse =
    '```json\n{"developerConsentRequired": false, "summary": "OK"}\n```\n' +
    'Примечание: анализ завершён {"extra": true}';

  const parsed = parseStructuredGptJson(gptResponse);
  assert.deepEqual(parsed, { developerConsentRequired: false, summary: 'OK' });
});

test('ignores leading garbage, trailing garbage, and stray unclosed braces after valid multi-page JSON', () => {
  const p1 = JSON.stringify(makeVisionChunk(1, 'Стр 1'));
  const p2 = JSON.stringify(makeVisionChunk(2, 'Стр 2'));
  const noisyPayload = `LOG_PREFIX_GARBAGE ${p1}\n${p2}\nTRAILING_GARBAGE {unclosed_brace_noise`;

  const extracted = parseVisionPagesFromRawResponse(noisyPayload, 15);
  assert.equal(extracted.completed, true);
  assert.equal(extracted.pages.length, 2);
  assert.equal(extracted.pages[0].fullText, 'Стр 1');
  assert.equal(extracted.pages[1].fullText, 'Стр 2');
});

test('NDJSON-first parser skips malformed middle line and merges all valid pages', () => {
  const p1 = JSON.stringify(makeVisionChunk(1, 'Первая'));
  const p2 = JSON.stringify(makeVisionChunk(2, 'Вторая'));
  const p3 = JSON.stringify(makeVisionChunk(3, 'Третья'));
  const ndjson = `\n  ${p1}  \nMALFORMED_LINE_WITHOUT_JSON\n${p2}\n\n${p3}\n`;

  const extracted = parseVisionPagesFromRawResponse(ndjson, 15);
  assert.equal(extracted.completed, true);
  assert.equal(extracted.pages.length, 3);
  assert.deepEqual(
    extracted.pages.map((p) => p.fullText),
    ['Первая', 'Вторая', 'Третья']
  );
});
