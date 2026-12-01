// Node run of the SAME bundling as QuickJS: worker module inlined as the main-thread worker.
import * as worker from "pdfjs-dist/legacy/build/pdf.worker.mjs";
globalThis.pdfjsWorker = worker;
await import("./extract-node.mjs");
