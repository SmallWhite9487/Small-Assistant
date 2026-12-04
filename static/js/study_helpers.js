(function () {
  "use strict";

  const SA = window.SA;

  SA.meaning = function (item, missing = SA.t("home.translation_missing")) {
    const language = SA.language();
    const key = { en: "en-us", dev: "en-us", "zh-TW": "zh-tw", "zh-CN": "zh-cn", ko: "ko", ja: "jp", "ja-Hani": "jp" }[language];
    return (item.meanings && item.meanings[key])
      || ((language === "en" || language === "dev") && item.meaning)
      || missing;
  };

  SA.checkBatches = async function (items, options) {
    const total = Math.ceil(items.length / options.size);
    for (let index = 0; index < total; index += 1) {
      const batch = items.slice(index * options.size, (index + 1) * options.size);
      if (options.before) options.before(batch, index, total);
      const data = await SA.api(options.path, {
        method: "POST",
        body: {
          provider: options.provider,
          language: SA.language(),
          [options.idField]: batch.map((item) => item.id),
        },
      });
      options.after(data, batch, index);
    }
  };

  SA.shuffle = function (items) {
    for (let index = items.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [items[index], items[swap]] = [items[swap], items[index]];
    }
    return items;
  };

  SA.gradeFlashcard = function (id, rating, revealedAt) {
    return SA.api("/api/study/" + encodeURIComponent(id) + "/grade", {
      method: "POST",
      body: {
        rating,
        correct: rating !== "again",
        duration: Math.max(0, (performance.now() - revealedAt) / 1000),
      },
    });
  };
})();
