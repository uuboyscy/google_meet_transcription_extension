# Google Meet Caption Transcriber

純 JavaScript 的 Chrome 擴充套件，不需要另外啟動本機伺服器。

## 安裝

1. 在 Chrome 開啟 `chrome://extensions/`。
2. 開啟右上角的「開發人員模式」。
3. 選擇「載入未封裝項目」。
4. 選擇此專案中的 `chrome_extension` 資料夾。
5. 若 Google Meet 已經開啟，重新整理該分頁。

更新程式後，請先在 `chrome://extensions/` 重新載入此擴充功能，再重新整理 Meet 分頁。

## 使用

1. 進入 Google Meet；第一次展開逐字稿時，如果 CC 尚未開啟，擴充功能會自動啟用字幕。
   新版 Meet 的「Captions and translation」會先展開上排控制，再選擇「Turn on captions」；不會啟用旁邊的「Translate speech」。
2. Meet 底部操作列旁會出現逐字稿按鈕；按一下即可展開或縮小 liquid glass 逐字稿面板。
3. 展開後可用「繁體中文」快速選擇 `Chinese, Mandarin (Traditional)`，或用「English」切換英文，並同步 Meet 原生 CC；其他語言仍可從 Meet 的「設定 → 字幕」選擇。
4. 點「選擇即時檔案」，選擇 Markdown 的儲存位置。之後的新字幕會持續寫入該檔案。
5. 也可以點「另存副本」，把目前內容另存到自行選擇的位置。

逐字稿同時保存在 Chrome 的本機儲存空間。重新整理 Meet 頁面後仍會保留，按「清除」才會建立新的逐字稿。

## 瀏覽器限制

- 即時寫入檔案需要 Chromium 的 File System Access API。
- Chrome 不會把完整路徑提供給擴充套件，因此界面只能顯示檔名。
- 重新整理或關閉 Meet 分頁後，需要再次選擇即時寫入的檔案；未匯出的內容仍保存在 Chrome 中。
