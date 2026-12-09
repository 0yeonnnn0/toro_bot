export interface BotStatus {
  online: boolean;
  uptime: number;
  guilds: number;
  stats: {
    messagesProcessed: number;
    repliesSent: number;
    startedAt: number;
  };
  queue: {
    activeCount: number;
    queueLength: number;
    maxConcurrent: number;
  };
  config: {
    replyChance: number;
    aiProvider: string;
    model: string;
  };
}

export interface LogEntry {
  timestamp: number;
  guild?: string;
  channel: string;
  author: string;
  content: string;
  botReplied: boolean;
  triggerReason: "mention" | "random" | null;
  botReply: string | null;
  responseTime: number | null;
  error: string | null;
  model: string | null;
}

export interface EventEntry {
  timestamp: number;
  type: string;
  detail: string;
}

export interface ErrorEntry {
  timestamp: number;
  type: string;
  message: string;
  detail: string;
}
