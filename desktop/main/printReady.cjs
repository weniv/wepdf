// 문서 스크립트는 끈 채, 앱이 작성한 읽기 전용 식으로 글꼴·그림의 준비를 확인한다.
const waitForPrintResources = async (contents) => {
  let timer;
  contents.debugger.attach("1.3");
  try {
    const response = await Promise.race([
      contents.debugger.sendCommand("Runtime.evaluate", {
        expression: `(async () => {
          document.body.getBoundingClientRect();
          await Promise.all([document.fonts.ready, ...[...document.images].map(image => image.decode())]);
          return true;
        })()`,
        awaitPromise: true,
        returnByValue: true,
      }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("글꼴·그림을 준비하는 데 시간이 오래 걸려요. 문서의 자료를 확인해 주세요.")), 30000); }),
    ]);
    if (response.exceptionDetails || response.result?.value !== true) throw new Error("문서의 그림을 읽지 못했어요. 그림 파일을 확인한 뒤 다시 내보내 주세요.");
  } finally {
    clearTimeout(timer);
    if (!contents.isDestroyed() && contents.debugger.isAttached()) contents.debugger.detach();
  }
};

module.exports = { waitForPrintResources };
