const maximum = 5 * 1024 * 1024;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/webp']);

function forbidden(bytes) {
  const signature = bytes.subarray(0, 4).toString('hex');
  return ['504b0304', '504b0506', '504b0708', '7f454c46', '52617221', '377abcaf', 'cafebabe', 'feedface', 'feedfacf'].includes(signature)
    || bytes.subarray(0, 2).equals(Buffer.from([0x4d, 0x5a])) || bytes.subarray(0, 2).equals(Buffer.from([0x1f, 0x8b]));
}

export function validateAttachments(messages) {
  for (const message of messages) {
    if ((message.attachments || []).length > 4) throw new Error('Attach at most four files to a message.');
    for (const attachment of message.attachments || []) {
      if (typeof attachment.name !== 'string' || !attachment.name || typeof attachment.data !== 'string') throw new Error('Invalid attachment.');
      if (/\.(exe|dll|msi|bat|cmd|com|scr|apk|zip|rar|7z|tar|gz|jar)$/i.test(attachment.name)) throw new Error(`${attachment.name}: Executables and archives are not supported.`);
      if (imageTypes.has(attachment.type)) {
        const prefix = `data:${attachment.type};base64,`;
        if (!attachment.data.startsWith(prefix)) throw new Error(`${attachment.name}: Invalid image encoding.`);
        const bytes = Buffer.from(attachment.data.slice(prefix.length), 'base64');
        if (bytes.length > maximum || bytes.length < 12) throw new Error(`${attachment.name}: Invalid or oversized image.`);
        const valid = attachment.type === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))
          : attachment.type === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
          : bytes.subarray(0,4).toString() === 'RIFF' && bytes.subarray(8,12).toString() === 'WEBP';
        if (!valid) throw new Error(`${attachment.name}: Image content does not match its file type.`);
      } else {
        const bytes = Buffer.from(attachment.data, 'utf8');
        if (bytes.length > maximum || attachment.type?.startsWith('image/') || forbidden(bytes) || bytes.includes(0) || attachment.data.includes('\ufffd')) throw new Error(`${attachment.name}: Only UTF-8 text, code, JSON, CSV, PNG, JPEG and WEBP files up to 5 MB are supported.`);
      }
    }
  }
}
