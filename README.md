<div align="center">
  <img src="./public/lite-voyager.svg" width="84" height="84" alt="Lite Voyager Logo" />
  <h1>lite-voyager</h1>
  <p>
    轻量、快速、低内存占用的 Google Gemini 网页端增强扩展。<br />
    基于 <strong>WXT + Vue 3 + TypeScript + Tailwind CSS</strong> 构建，仅在 Gemini 页面按需挂载，无常驻后台进程。
  </p>
</div>

## 为什么做 lite-voyager

受开源项目 Voyager 启发，本项目只保留日常高频使用的核心功能，剔除冗余模块与常驻后台开销，追求启动快、体积小（打包约 102 KB）、视觉贴近 Gemini 原生质感。

## 核心功能

### 1. 多级彩色文件夹管理

* **无限层级归类**：支持创建根文件夹与嵌套子文件夹，自由整理历史对话。
* **自定义外观**：内置多组低饱和度色板，折叠与展开状态自动切换图标形态。
* **拖拽与同步**：支持从 Gemini 原生历史列表直接拖拽归类、跨文件夹调整层级、双击或菜单重命名，并自动同步原生对话标题变更。

### 2. 对话时间轴导航

* **轮次刻度尺**：屏幕右侧贴边悬浮极简刻度条，实时高亮当前阅读轮次；点击平滑跳转并附带微光定位提示。
* **书签与备注**：支持为关键轮次添加书签与自定义备注，顶部可一键筛选「仅看已标记轮次」。
* **懒加载预览**：悬停节点时按需提取对应提问摘要，长对话下无额外 DOM 克隆开销。

### 3. 实时额度与重置监控

* **同源配额解析**：右下角环形胶囊实时显示剩余额度百分比；展开卡片可查看当前（5 小时）、每日与每周限额及精确重置倒计时。
* **智能刷新与共享**：发送提问后 6 秒及到达重置点自动刷新；多标签页通过本地存储共享缓存，减少重复请求。

### 4. 长代码与输入体验优化

* **折叠与吸顶栏**：超过 20 行或高度超过 380px 的代码块默认折叠并带底部渐隐遮罩；展开后向下滚动时，顶部语言与操作栏自动吸顶，收起时平滑滚回代码块顶部。
* **快捷键调整**：输入框按 `Enter` 换行，`Ctrl + Enter`（macOS 为 `Cmd + Enter`）发送。
* **原生视觉融合**：自动跟随 Gemini 浅色/深色主题，提取原生侧边栏字体、字号、行高与高亮配色，并通过 Shadow DOM 隔离样式。

## 安装使用

### 方式一：下载预打包版本（推荐）

1. 前往本仓库 **Releases** 页面，下载 `gemini-folders-timeline-1.0.0-chrome.zip` 并解压。
2. 打开 Chrome 或 Edge，访问 `chrome://extensions/`（Edge 为 `edge://extensions/`）。
3. 开启右上角 **开发者模式**。
4. 点击 **加载已解压的扩展程序**，选择解压后的目录，刷新 Gemini 页面即可生效。

### 方式二：从源码构建

```bash
git clone https://github.com/devfumiya/lite-voyager.git
cd lite-voyager

# 安装依赖
npm install

# 本地开发（热重载）
npm run dev

# 类型检查
npm run compile

# 生产构建并打包（输出至 .output/）
npm run zip

```