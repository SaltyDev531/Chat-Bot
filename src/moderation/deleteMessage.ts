import type { ApiClient } from "@twurple/api";

interface DeleteMessageOptions {
    apiClient: ApiClient;
    botUserId: string;
    broadcasterId: string;
    messageId: string;
}

export async function deleteModeratedMessage({
    apiClient,
    botUserId,
    broadcasterId,
    messageId,
}: DeleteMessageOptions): Promise<void> {
    if (!botUserId || !broadcasterId) {
        throw new Error(
            'Refusing message deletion: missing bot or broadcaster ID.',
        );
    }

    if (!messageId?.trim()) {
        throw new Error(
            'Refusing message deletion: missing message ID.',
        );
    }

    await apiClient.asUser(botUserId, async (ctx) => {
        await ctx.moderation.deleteChatMessages(
            broadcasterId,
            messageId,
        );
    });
}