import { ReadableStream, WritableStream, TransformStream } from "web-streams-polyfill";
globalThis.ReadableStream = ReadableStream; globalThis.WritableStream = WritableStream; globalThis.TransformStream = TransformStream;
