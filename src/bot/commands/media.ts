import {
  MessageFlags,
  type ChatInputCommandInteraction,
  type InteractionEditReplyOptions,
  type MessageCreateOptions,
} from "discord.js";
import { generateImage, type ImageModel } from "../draw";

const IMAGE_FAILURE_MESSAGE = "이미지 생성에 실패했다냥... @д@";

type DrawReplyPayload = Pick<MessageCreateOptions, "content" | "files">;

async function sendCompletedDrawMessage(
  interaction: ChatInputCommandInteraction,
  payload: DrawReplyPayload,
): Promise<void> {
  const publicPayload: MessageCreateOptions = { ...payload, allowedMentions: { parse: [] } };

  if (interaction.channel?.isSendable()) {
    await interaction.channel.send(publicPayload);
    await interaction.deleteReply().catch(() => {});
    return;
  }

  await interaction.editReply(publicPayload as InteractionEditReplyOptions);
}

// ── /draw ──
export async function handleDraw(interaction: ChatInputCommandInteraction): Promise<void> {
  const prompt = interaction.options.getString("prompt", true);
  const quality = (interaction.options.getString("quality") || "flash") as ImageModel;
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  try {
    const result = await generateImage(prompt, quality);
    if (result) {
      const label = result.usedModel === "pro" ? ` (${result.provider} high)` : ` (${result.provider} fast)`;
      await sendCompletedDrawMessage(interaction, {
        content: `**${prompt}**${label}`,
        files: [result.attachment],
      });
    } else {
      await sendCompletedDrawMessage(interaction, { content: IMAGE_FAILURE_MESSAGE });
    }
  } catch (err) {
    console.warn(`[Image] /draw failed: ${(err as Error).message.slice(0, 160)}`);
    await sendCompletedDrawMessage(interaction, { content: IMAGE_FAILURE_MESSAGE });
  }
}
