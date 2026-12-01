import 'server-only';

import { BedrockRuntimeClient, InvokeModelCommand } from '@aws-sdk/client-bedrock-runtime';
import sharp from 'sharp';

let client: BedrockRuntimeClient | undefined;

export async function embedItemImage(webp: Buffer) {
  const modelId = process.env.BEDROCK_IMAGE_EMBEDDING_MODEL_ID?.trim();
  if (!modelId) return undefined;

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const region = process.env.AWS_REGION?.trim();
    const dimensions = Number(process.env.BEDROCK_IMAGE_EMBEDDING_DIMENSIONS ?? '1024');
    if (!region || ![256, 384, 1024].includes(dimensions)) {
      throw new Error('InvalidEmbeddingConfiguration');
    }

    const jpeg = await sharp(webp).flatten({ background: '#ffffff' }).jpeg().toBuffer();
    client ??= new BedrockRuntimeClient({ region, maxAttempts: 1 });
    const controller = new AbortController();
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => {
        controller.abort();
        reject(new Error('EmbeddingTimeout'));
      }, 5000);
    });
    const request = client.send(
      new InvokeModelCommand({
        modelId,
        contentType: 'application/json',
        accept: 'application/json',
        body: JSON.stringify({
          inputImage: jpeg.toString('base64'),
          embeddingConfig: { outputEmbeddingLength: dimensions },
        }),
      }),
      { abortSignal: controller.signal },
    );
    const response = await Promise.race([request, deadline]);
    const { embedding } = JSON.parse(new TextDecoder().decode(response.body));
    if (
      !Array.isArray(embedding) ||
      embedding.length !== dimensions ||
      !embedding.every((value) => typeof value === 'number' && Number.isFinite(value))
    ) {
      throw new Error('InvalidEmbeddingResponse');
    }
    return { embedding: embedding as number[], embeddingModel: modelId };
  } catch (error) {
    const category =
      error instanceof Error &&
      error.name === 'Error' &&
      ['InvalidEmbeddingConfiguration', 'InvalidEmbeddingResponse', 'EmbeddingTimeout'].includes(
        error.message,
      )
        ? error.message
        : error instanceof Error
          ? error.name
          : 'UnknownError';
    console.warn('Item photo embedding failed', { modelId, category });
    return undefined;
  } finally {
    clearTimeout(timeout);
  }
}
