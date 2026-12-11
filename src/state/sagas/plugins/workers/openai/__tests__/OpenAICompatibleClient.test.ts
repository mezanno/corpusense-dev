import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAICompatibleClient } from '../OpenAICompatibleClient';
import { LLMRequest } from '../types';

const BASE_URL = 'https://example.org/v1';

const sseStream = (chunks: unknown[]) => {
  const encoder = new TextEncoder();

  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      }
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
};

const okResponse = () =>
  ({
    ok: true,
    status: 200,
    body: sseStream([{ choices: [{ index: 0, delta: { content: '{"a":1}' } }] }]),
  }) as unknown as Response;

const baseRequest: LLMRequest = {
  model: 'model-1',
  messages: [{ role: 'user', content: 'hello' }],
};

const createClient = () => new OpenAICompatibleClient({ apiKey: 'key', baseURL: BASE_URL });

const requestBody = (fetchMock: ReturnType<typeof vi.fn>) => {
  const [, init] = fetchMock.mock.lastCall as [string, RequestInit];

  return JSON.parse(init.body as string) as Record<string, unknown>;
};

const mockFetch = () => {
  const fetchMock = vi.fn().mockImplementation(() => okResponse());
  vi.stubGlobal('fetch', fetchMock);

  return fetchMock;
};

describe('OpenAICompatibleClient reasoning parameters', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('sends the same body as before when neither option is set', async () => {
    const fetchMock = mockFetch();

    await createClient().complete({ ...baseRequest, responseFormat: { type: 'json_object' } });

    const body = requestBody(fetchMock);

    expect(body).not.toHaveProperty('reasoning_effort');
    expect(body).not.toHaveProperty('chat_template_kwargs');
    expect(body).toEqual({
      model: 'model-1',
      messages: [{ role: 'user', content: 'hello' }],
      response_format: { type: 'json_object' },
      stream: true,
    });
  });

  it('sends reasoning_effort verbatim when set', async () => {
    const fetchMock = mockFetch();

    await createClient().complete({ ...baseRequest, reasoningEffort: 'off' });

    expect(requestBody(fetchMock).reasoning_effort).toBe('off');
  });

  it('merges extraBody alongside the standard fields', async () => {
    const fetchMock = mockFetch();

    await createClient().complete({
      ...baseRequest,
      extraBody: { chat_template_kwargs: { enable_thinking: false } },
    });

    expect(requestBody(fetchMock)).toMatchObject({
      model: 'model-1',
      chat_template_kwargs: { enable_thinking: false },
    });
  });

  it('lets extraBody override standard fields', async () => {
    const fetchMock = mockFetch();

    await createClient().complete({
      ...baseRequest,
      responseFormat: { type: 'json_object' },
      extraBody: { response_format: { type: 'text' } },
    });

    expect(requestBody(fetchMock).response_format).toEqual({ type: 'text' });
  });

  it('keeps stream: true even when extraBody tries to disable streaming', async () => {
    const fetchMock = mockFetch();

    await createClient().complete({ ...baseRequest, extraBody: { stream: false } });

    expect(requestBody(fetchMock).stream).toBe(true);
  });

  it('reassembles streamed content', async () => {
    mockFetch();

    const response = await createClient().complete(baseRequest);

    expect(response.content).toBe('{"a":1}');
  });
});
