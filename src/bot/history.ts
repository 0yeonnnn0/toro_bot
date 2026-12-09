export interface ImageData {
  mimeType: string;
  data: string; // base64
}

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
  discordUserId?: string;
  displayName?: string;
  imageData?: ImageData;
}
