# HappyWan 视频提示词

使用百炼业务空间或 Token Plan 生成视频时，先按本指导编写提示词，再通过 `aigc-video-gen` 提交。

## 组织画面与声音

- 简单镜头写清主体、所处空间、动作先后和拍摄方式。用可观察的动作表达情绪，例如“攥紧票根后抬头望向站牌”。
- 多镜头先交代故事概要和全片设定，再逐镜头写主体、动作、景别/运镜和声音。人物外观、位置、视线、道具与运动方向要能衔接；剧情发生变化时交代原因。
- 用镜头编号或连续时间区间安排事件。区间覆盖目标时长，每段给动作与台词留足时间；关键同步点可写到0.1秒。时间描述是生成要求，成片仍需核验。
- 台词写原句并标注说话人；分别说明人声、环境声、音效与配乐的来源、音量关系和进出时机。参考音轨、口型和逐字台词要逐项审片，不把引用当作保真保证。
- 明确限制和需保留的内容，如“保留风铃与脚步声，不加配乐和字幕”。`--no-audio` 会关闭全部声音，不能用来表达仅关闭 BGM。

## 绑定参考素材

- 图片、视频、音频各自按 CLI 参数的传入顺序编号，从1开始：`@图1`、`@视频1`、`@音频1`。不要按三类混排后的总序号引用。
- 说明素材对应的主体、用途和适用镜头，区分参考外貌、动作、镜头、场景、风格、音色和原台词。例如：“人物发型参考@图1，镜头2只沿用@视频1的推镜速度，配音音色参考@音频1，台词使用本稿。”
- 素材已清楚呈现的细节无需重复罗列；要排除的原背景、人物、字幕或原声须明确写出。不要引用未传入的素材编号。
- 需要精确首尾画面时使用 `--image` / `--last-frame`；它们与参考素材互斥。不要仅在 prompt 写“作为首帧”来替代首帧参数。

```bash
aigc-video-gen --platform dashscope \
  --ref-image ceramicist.png --ref-image cup.png \
  --prompt '写实陶艺短片。人物外貌参考@图1，杯子形状参考@图2，保持服装与器物连续。0–4秒：中景固定机位，陶艺师将杯子放上木桌，保留轻微落桌声。4–8秒：切杯口近景，人物缓缓转动杯子，窗光扫过釉面。只有室内环境声，不加配乐、对白和字幕。' \
  --duration 8 --ratio 9:16 \
  --output output_videos/ceramics/generations/01.mp4
```

## 编辑与延长

- 编辑时区分要改变的主体/环境/声音和必须保持的内容；使用 `--reference-task-type edit --ratio adaptive --duration -1`，并传入待编辑的 `--ref-video`。
- 延长时写清向前、向后或双向延长，以及衔接动作、光线与声音；使用 `--reference-task-type extend --ratio adaptive`，仅传 `--ref-video`。单向结果仅含新增段，后期再与原片拼接；双向结果包含原片。
- 显式任务类型仅用于 HappyWan，当前不回退 Wan3.0。普通参考生成省略 `--reference-task-type`，由脚本选择 `reference`，保留兼容回退。

```bash
aigc-video-gen --platform dashscope --reference-task-type edit \
  --ref-video 'https://example.com/source.mp4' \
  --prompt '将视频1中背景的蓝色窗帘改为米白色，保留人物外貌、服装、动作、原有镜头运动与声音，不添加文字。' \
  --ratio adaptive --duration -1 \
  --output output_videos/ceramics/generations/02.mp4
```

详细场景可查官方 [HappyWan Prompt 指南](https://docs.bailian.console.aliyun.com/zh/model-studio/happywan-video-generation-prompt-guide)；参数和素材约束查 [HappyWan 使用指南](https://docs.bailian.console.aliyun.com/zh/model-studio/happywan-guide)与 [API 参考](https://docs.bailian.console.aliyun.com/zh/model-studio/happywan-video-generation-api-reference)。
