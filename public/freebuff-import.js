// Freebuff's native /export <name>.json produces its ChatMessage array.
export function importFreebuffMessages(raw, modelName = 'Freebuff') {
  if (!Array.isArray(raw) || raw.length > 1000) throw new Error('Choose a Freebuff conversation with up to 1,000 messages.');
  const messages = [];
  for (const value of raw) {
    if (!value || !['user','ai','agent','error'].includes(value.variant)) continue;
    const blocks = Array.isArray(value.blocks) ? value.blocks : [];
    const text = blocks.filter(block => block?.type === 'text' && block.textType !== 'reasoning' && typeof block.content === 'string').map(block => block.content).join('\n\n');
    const reasoning = blocks.filter(block => block?.type === 'text' && block.textType === 'reasoning' && typeof block.content === 'string').map(block => block.content).join('\n\n');
    const tools = blocks.filter(block => block?.type === 'tool' && typeof block.toolName === 'string');
    const content = (value.variant === 'user' ? value.content : text || value.content) || '';
    const message = { role: value.variant === 'user' ? 'user' : 'assistant', content: typeof content === 'string' ? content : '', nativeFreebuff: true };
    if(typeof value.id==='string')message.nativeId=value.id;
    if(value.variant==='ai')message.nativeComplete=value.isComplete===true||value.isCompletion===true||Boolean(value.completionTime);
    if (message.role === 'assistant') message.model = typeof value.agent?.agentName==='string' ? value.agent.agentName : modelName;
    if (reasoning) message.reasoning = reasoning;
    if (tools.length) {
      message.activity = tools.map(block => block.toolName);
      message.console = tools.map(block => typeof block.output==='string' ? block.output : '').filter(Boolean).join('\n').slice(0,64000);
    }
    if (value.variant === 'error') message.error = message.content || 'Freebuff reported an error.';
    if (message.content || message.error || reasoning || tools.length) messages.push(message);
  }
  if (!messages.length) throw new Error('No conversation messages were found in the Freebuff export.');
  return messages;
}
