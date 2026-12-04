export type ToolbarMessage = { role: "system" | "user" | "assistant"; content: string };

export interface ReaderModel {
  isConfigured(): boolean;
  openSettings(): void;
  request(messages: ToolbarMessage[], signal?: AbortSignal, maxTokens?: number): Promise<{ text: string; finishReason?: string }>;
}
