import { randomUUID } from 'node:crypto';
import { GoogleGenAI } from '@google/genai';
function responseObject(value) {
    if (typeof value !== 'string')
        return { result: value };
    try {
        const parsed = JSON.parse(value);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
            ? parsed
            : { result: parsed };
    }
    catch (error) {
        if (!(error instanceof SyntaxError))
            throw error;
        return { result: value };
    }
}
export function toGenerateContentContents(input) {
    const contents = [];
    const addUser = (parts) => { if (parts.length)
        contents.push({ role: 'user', parts }); };
    const addModelPart = (part) => {
        const last = contents.at(-1);
        if (last?.role === 'model')
            (last.parts ??= []).push(part);
        else
            contents.push({ role: 'model', parts: [part] });
    };
    for (const step of input) {
        if (step.type === 'user_input') {
            const parts = (Array.isArray(step.content) ? step.content : [])
                .flatMap((item) => item.type === 'text' && typeof item.text === 'string'
                ? [{ text: item.text }] : []);
            addUser(parts);
        }
        else if (step.type === 'model_output') {
            for (const item of Array.isArray(step.content) ? step.content : []) {
                if (item.type === 'text' && typeof item.text === 'string')
                    addModelPart({ text: item.text });
                else if (item.type === 'function_call' && typeof item.name === 'string') {
                    addModelPart({ functionCall: { id: item.id, name: item.name, args: item.arguments ?? {} }, thoughtSignature: item.signature });
                }
            }
        }
        else if (step.type === 'function_call') {
            addModelPart({
                functionCall: { id: step.id, name: step.name, args: step.arguments ?? {} },
                thoughtSignature: step.signature ?? step.thoughtSignature,
            });
        }
        else if (step.type === 'function_result') {
            const result = Array.isArray(step.result)
                ? step.result.map((item) => typeof item.text === 'string' ? item.text : '').join('\n')
                : step.result;
            addUser([{
                    functionResponse: {
                        id: step.call_id,
                        name: step.name,
                        response: responseObject(result),
                    },
                }]);
        }
    }
    return contents;
}
export function geminiModel(apiKey, model) {
    const ai = new GoogleGenAI({ apiKey });
    return {
        async turn({ system, input, tools, onText }) {
            const stream = await ai.models.generateContentStream({
                model,
                contents: toGenerateContentContents(input),
                config: {
                    systemInstruction: system,
                    ...(tools.length ? {
                        tools: [{
                                functionDeclarations: tools.map(({ name, description, parameters }) => ({
                                    name,
                                    description,
                                    parametersJsonSchema: parameters,
                                })),
                            }],
                    } : {}),
                    httpOptions: { timeout: 60_000, retryOptions: { attempts: 2, initialDelay: 0.5, maxDelay: 2, jitter: 0.2 } },
                },
            });
            let text = '';
            const calls = new Map();
            let usage = { inputTokens: 0, outputTokens: 0 };
            for await (const chunk of stream) {
                for (const part of chunk.candidates?.[0]?.content?.parts ?? []) {
                    if (part.text && !part.thought) {
                        text += part.text;
                        onText(part.text);
                    }
                    if (part.functionCall?.name) {
                        const call = part.functionCall;
                        const key = call.id ?? `${call.name}:${JSON.stringify(call.args ?? {})}`;
                        const existing = calls.get(key);
                        calls.set(key, {
                            call: existing
                                ? { ...existing.call, ...call, args: { ...existing.call.args, ...call.args } }
                                : call,
                            signature: part.thoughtSignature ?? existing?.signature,
                        });
                    }
                }
                if (chunk.usageMetadata) {
                    usage = {
                        inputTokens: (chunk.usageMetadata.promptTokenCount ?? 0) + (chunk.usageMetadata.toolUsePromptTokenCount ?? 0),
                        outputTokens: (chunk.usageMetadata.candidatesTokenCount ?? 0) + (chunk.usageMetadata.thoughtsTokenCount ?? 0),
                    };
                }
            }
            const steps = [];
            if (text)
                steps.push({ type: 'model_output', content: [{ type: 'text', text }] });
            for (const { call, signature } of calls.values()) {
                steps.push({
                    type: 'function_call',
                    id: call.id ?? randomUUID(),
                    name: call.name,
                    arguments: call.args ?? {},
                    signature,
                });
            }
            if (!steps.length)
                throw new Error('Gemini returned neither text nor a tool call');
            return { steps, usage };
        },
    };
}
