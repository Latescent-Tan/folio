/**
 * 跨运行时 Blob 读取兼容工具：
 * 优先使用 Blob.arrayBuffer()；在 Android System WebView 70 等旧环境中降级至 Response / FileReader。
 */
export async function readBlobAsArrayBuffer(
  input: Blob | ArrayBuffer | Uint8Array,
): Promise<ArrayBuffer> {
  if (input instanceof ArrayBuffer) return input;
  if (ArrayBuffer.isView(input)) {
    const copy = new Uint8Array(input.byteLength);
    copy.set(new Uint8Array(input.buffer, input.byteOffset, input.byteLength));
    return copy.buffer;
  }
  if (typeof input.arrayBuffer === 'function') {
    return input.arrayBuffer();
  }
  if (typeof Response !== 'undefined') {
    return new Response(input).arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) resolve(reader.result);
      else reject(new Error('BLOB_READ_FAILED'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('BLOB_READ_FAILED'));
    reader.readAsArrayBuffer(input);
  });
}

/**
 * 兼容 Android System WebView 70 的 Blob/File 文本读取（Blob.text() 自 Chrome 76 才支持）。
 */
export async function readBlobAsText(input: Blob): Promise<string> {
  if (typeof input.text === 'function') {
    return input.text();
  }
  const buf = await readBlobAsArrayBuffer(input);
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(buf);
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') resolve(reader.result);
      else reject(new Error('BLOB_READ_FAILED'));
    };
    reader.onerror = () => reject(reader.error ?? new Error('BLOB_READ_FAILED'));
    reader.readAsText(input, 'utf-8');
  });
}
