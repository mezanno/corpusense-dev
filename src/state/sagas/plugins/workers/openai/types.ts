import { LLMReasoningEffort } from '@/data/models/LLMProfile';

interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMRequest {
  model: string;
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: {
    type: 'json_object' | 'text';
  };

  /**
   * Envoyé sous `reasoning_effort` uniquement si défini : un endpoint strict
   * doit continuer de recevoir exactement la même requête qu'avant.
   */
  reasoningEffort?: LLMReasoningEffort;

  /**
   * Échappatoire pour les paramètres propres à un endpoint (dialectes vLLM,
   * OpenRouter…). Fusionné dans le corps de la requête après les champs
   * standard ; ne peut pas écraser `stream`, invariant du client.
   */
  extraBody?: Record<string, unknown>;
}

export interface LLMResponse {
  content: string;
}

export interface LLMClient {
  complete(request: LLMRequest): Promise<LLMResponse>;
}
