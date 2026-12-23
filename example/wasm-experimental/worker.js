import createVoicevoxCore from "./wasm_browser_api_example.js";

const dictDirName = "open_jtalk_dic_utf_8-1.11";
const dictFiles = [
  "char.bin",
  "left-id.def",
  "matrix.bin",
  "pos-id.def",
  "rewrite.def",
  "right-id.def",
  "sys.dic",
  "unk.dic",
];
const voiceModelPath = "/sample.vvm";
// `Onnxruntime::LIB_RECOMMENDED_UNVERSIONED_FILENAME`と同じ名前
const onnxruntimeFileName = "libvoicevox_onnxruntime.so";
const defaultStyleId = 302;

const log = (text) => self.postMessage({ type: "log", text });

const fetchBytes = async (path) => {
  const response = await fetch(new URL(path, import.meta.url));
  if (!response.ok) {
    throw new Error(`${path} fetch failed with HTTP ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
};

/**
 * 推論に使うスレッド数。
 *
 * スレッドを使うにはWorker間でメモリを共有する必要があり、ページが`crossOriginIsolated`
 * (COOP/COEPヘッダーが付与されている)でなければならない。そうでなければ1スレッドで動かす。
 */
const cpuNumThreads = (() => {
  if (!self.crossOriginIsolated) {
    return 1;
  }
  const requested = Number(
    new URL(import.meta.url).searchParams.get("threads"),
  );
  return requested > 0
    ? requested
    : Math.min(navigator.hardwareConcurrency ?? 1, 4);
})();

let core;

const loadCore = () =>
  createVoicevoxCore({
    noInitialRun: true,
    // `-sPTHREAD_POOL_SIZE=Module.pthreadPoolSize`で参照される。
    // ONNX Runtimeのスレッドプールは呼び出し元を含めて`cpuNumThreads`本のスレッドを使う
    pthreadPoolSize: cpuNumThreads - 1,
    locateFile: (path) => new URL(path, import.meta.url).href,
    printErr: (...values) => log(values.join(" ")),
    onAbort: (reason) =>
      self.postMessage({
        type: "fatal",
        message: `Emscripten aborted: ${reason}`,
      }),
  });

/** Coreの関数を呼び、結果バッファの中身を返す。失敗時は結果バッファのメッセージで例外にする */
const call = (name, argTypes, args) => {
  const resultCode = core.ccall(name, "number", argTypes, args);
  const pointer = core._voicevox_wasm_result_pointer();
  const length = core._voicevox_wasm_result_length();
  const result = core.HEAPU8.slice(pointer, pointer + length);
  if (resultCode !== 0) {
    throw new Error(`${name}: ${new TextDecoder().decode(result)}`);
  }
  return result;
};
const callJson = (name, argTypes, args) =>
  JSON.parse(new TextDecoder().decode(call(name, argTypes, args)));

const initialize = async () => {
  core = await loadCore();

  // ONNX Runtimeはサイドモジュールとして別配布されるため、FSに書き込んでからCore側で`dlopen`する
  core.FS.writeFile(
    `/${onnxruntimeFileName}`,
    await fetchBytes(`./${onnxruntimeFileName}`),
  );
  call(
    "voicevox_wasm_load_onnxruntime",
    ["string", "number"],
    [`/${onnxruntimeFileName}`, cpuNumThreads],
  );
  log(
    `Loaded ${onnxruntimeFileName} (crossOriginIsolated: ${self.crossOriginIsolated}, cpuNumThreads: ${cpuNumThreads})`,
  );

  core.FS.mkdir(`/${dictDirName}`);
  await Promise.all(
    dictFiles.map(async (file) => {
      const bytes = await fetchBytes(`./${dictDirName}/${file}`);
      core.FS.writeFile(`/${dictDirName}/${file}`, bytes);
    }),
  );
  log(`Loaded Open JTalk dictionary (${dictFiles.length} files)`);
  call("voicevox_wasm_initialize", ["string"], [`/${dictDirName}`]);

  core.FS.writeFile(voiceModelPath, await fetchBytes("./sample.vvm"));
  const metas = callJson(
    "voicevox_wasm_load_voice_model",
    ["string"],
    [voiceModelPath],
  );
  // 音声モデルはCore側に読み込み済みなので、MEMFS上のコピーを解放する
  core.FS.unlink(voiceModelPath);
  const styles = metas.flatMap((character) =>
    character.styles.map(
      (style) => `${style.id}: ${character.name} (${style.name})`,
    ),
  );
  log(`Loaded sample.vvm\n${styles.join("\n")}`);
};

const synthesize = (text, styleId) => {
  const audioQuery = callJson(
    "voicevox_wasm_create_audio_query",
    ["string", "number"],
    [text, styleId],
  );
  log(`AudioQuery: ${audioQuery.kana}`);
  return call(
    "voicevox_wasm_synthesis",
    ["string", "number", "number"],
    [JSON.stringify(audioQuery), styleId, 1],
  );
};

let ready = false;

self.addEventListener("message", ({ data }) => {
  if (data.type !== "synthesize") {
    return;
  }
  if (!ready) {
    self.postMessage({ type: "error", message: "Core is not ready yet" });
    return;
  }
  try {
    const styleId = data.styleId ?? defaultStyleId;
    const start = performance.now();
    const wav = synthesize(data.text, styleId);
    const elapsed = Math.round(performance.now() - start);
    self.postMessage(
      {
        type: "success",
        text: `Synthesized "${data.text}" (style ${styleId}) in ${elapsed} ms`,
        wavLength: wav.byteLength,
        wav: wav.buffer,
      },
      [wav.buffer],
    );
  } catch (error) {
    self.postMessage({ type: "error", message: error.message });
  }
});

try {
  await initialize();
  ready = true;
  self.postMessage({ type: "ready" });
} catch (error) {
  self.postMessage({ type: "fatal", message: error.message });
}
