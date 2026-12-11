/**
 * Valeurs possibles du paramètre `reasoning_effort`, envoyées telles quelles
 * à l'API. Elles couvrent les dialectes rencontrés côté endpoints compatibles :
 *
 * - `none` : OpenAI (Responses API), certaines passerelles
 * - `off` : Mistral (Magistral)
 * - `minimal` | `low` | `medium` | `high` : OpenAI et répliques
 *
 * La disponibilité dépend du modèle servi : un endpoint inconnu peut rejeter
 * ou ignorer la valeur. Pour les dialectes hors standard (par ex.
 * `chat_template_kwargs` de vLLM), utiliser `extraBody`.
 */
export const LLM_REASONING_EFFORTS = ['none', 'off', 'minimal', 'low', 'medium', 'high'] as const;

export type LLMReasoningEffort = (typeof LLM_REASONING_EFFORTS)[number];

export interface LLMProfile {
  id: string;
  name: string;
  baseUrl: string;
  apiKey: string;
  model: string;

  /**
   * Niveau d'effort de raisonnement du modèle (modèles à reasoning : R1,
   * Qwen3, o-series, Magistral…). Absent = paramètre non envoyé, l'endpoint
   * applique son comportement par défaut.
   */
  reasoningEffort?: LLMReasoningEffort;

  /**
   * Paramètres additionnels fusionnés dans le corps de la requête
   * (chat/completions), pour les champs propres à un endpoint donné.
   * Ne peut pas écraser `stream`, invariant interne du client.
   */
  extraBody?: Record<string, unknown>;
}
