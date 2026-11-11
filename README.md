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

字幕會自動保存在 Chrome 本機。同一個 Meet 分頁重新整理後可以接著擷取。按「移到歷史」會先保存目前的逐字稿，再清空面板。

點瀏覽器工具列的擴充功能圖示，選擇「歷史逐字稿」，就能預覽或下載先前的內容，不需要開著 Meet。每筆逐字稿從最後一則字幕起保留七天，到期後由擴充功能自動清除。若 Chrome 在到期時關閉或電腦休眠，會在恢復執行後補清。

## 瀏覽器限制

- 即時寫入檔案需要 Chromium 的 File System Access API。
- Chrome 不會把完整路徑提供給擴充套件，因此界面只能顯示檔名。
- 重新整理、關閉 Meet 分頁或將目前逐字稿移到歷史後，需要為下一份逐字稿重新選擇即時寫入的檔案。
