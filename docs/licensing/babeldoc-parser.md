# BabelDoc解析包第三方许可

本文件适用于BabelDOC可选解析组件。通用资源包包含模型权重、字体、CMap、分词数据及工作脚本。Python及依赖由项目以离线运行时单独分发，依赖的许可随各自运行时保留。插件主体的MIT许可不替代这些组件的许可。

| 组件 | 许可与来源 |
| --- | --- |
| BabelDOC 0.6.4 | [AGPL-3.0](https://github.com/funstory-ai/BabelDOC/blob/v0.6.4/LICENSE)，由[PyPI 0.6.4](https://pypi.org/project/BabelDOC/0.6.4/#files)提供。 |
| PyMuPDF及MuPDF | 离线运行时使用PyMuPDF 1.28.2及MuPDF 1.28.2，采用AGPL-3.0或商业许可。[上游许可](https://pymupdf.io/licensing) |
| Levenshtein | 离线运行时包含0.27.6，GPL-2.0-or-later。[上游源码及许可](https://pypi.org/project/Levenshtein/0.27.6/) |
| DocLayout-YOLO ONNX权重 | [ONNX转换版本](https://huggingface.co/wybxc/DocLayout-YOLO-DocStructBench-onnx)与[原始权重](https://huggingface.co/juliozhao/DocLayout-YOLO-DocStructBench)均标注Apache-2.0。随包ONNX文件的SHA-256为`fece9af02f618b603ff7921ccec6861d13e7e1f9830e091dfb7e8ad9311e5b21`，与转换版本一致。[上游代码](https://github.com/opendatalab/DocLayout-YOLO)随其自身许可提供。 |
| CMap和分词数据 | CMap JSON来自[BabelDOC-Assets](https://github.com/funstory-ai/BabelDOC-Assets/tree/main/cmap)，Adobe上游资源的版权及许可见[Adobe CMap Resources](https://github.com/adobe-type-tools/cmap-resources/blob/master/LICENSE.md)。分词数据采用[tiktoken的o200k_base](https://github.com/openai/tiktoken/blob/main/tiktoken_ext/openai_public.py)，tiktoken的许可证随对应Python包保留。 |
| LitMTrans工作脚本 | 对应源码为2.1.9的`src/babeldoc-worker.py`，构建入口为`scripts/build-babeldoc-parser-package.py`，两者也收录在源码附件。 |
| OpenCV及随包FFmpeg | 五个平台运行时均使用`opencv-python-headless` 5.1.0.95（OpenCV采用Apache-2.0）。Windows、Linux运行时随包FFmpeg为LGPL构型（Windows对应`opencv_3rdparty`构建，Linux对应FFmpeg 9.0.2），对应源码已收录在源码附件；macOS ARM64与x64运行时由上游`opencv-python-headless` 5.1.0.95源码以`-DWITH_FFMPEG=OFF`及内置宽松许可编解码器编译，不含FFmpeg及任何Homebrew GPL/LGPL动态库，仅链接macOS系统库。上游许可文件位于运行时的`cv2/LICENSE*.txt`。 |

离线运行时对应的BabelDOC、PyMuPDF、MuPDF及Levenshtein源码应与运行时一起提供；具体版本和校验值见发布附件的源码清单。工作脚本直接使用BabelDOC和PyMuPDF，独立进程调用本身不能确定组合许可边界，发布前需对实际分发方案确认该边界。

随包字体使用[SIL Open Font License 1.1](https://openfontlicense.org/open-font-license-official-text/)。完整许可文本见`licenses/OFL-1.1.txt`。字体文件保留其内嵌版权信息。

| 字体 | 版权和上游 |
| --- | --- |
| Go Noto Kurrent、Noto Sans、Noto Serif | Copyright 2022 The Noto Project Authors。Go Noto的打包项目见[Go Noto Universal](https://github.com/satbyy/go-noto-universal)，字体上游见[Noto](https://github.com/notofonts/latin-greek-cyrillic)。 |
| Klee One | Copyright 2020 The Klee Project Authors。[上游](https://github.com/fontworks-fonts/Klee/blob/master/OFL.txt) |
| 霞鹜文楷GB、TC | Copyright 2022–2025 LXGW，Copyright 2020 The Klee Project Authors。[GB上游](https://github.com/lxgw/LxgwWenkaiGB) · [TC上游](https://github.com/lxgw/LxgwWenkaiTC) |
| Maru Buri | © NAVER Corp. © NAVER Cultural Foundation Corp.；Copyright (c) 2010 NAVER Corporation，保留字体名称MaruBuri。[NAVER许可与完整保留名称列表](https://help.naver.com/service/30048/contents/25663?lang=ko&osType=COMMONOS) |
| Source Han Sans、Source Han Serif | © 2014–2021、2017–2024 Adobe，保留字体名称Source。[TrueType转换上游](https://github.com/Pal3love/Source-Han-TrueType) |

Maru Buri上游版权声明：Copyright (c) 2010, NAVER Corporation with Reserved Font Name Nanum, Naver Nanum, NanumGothic, Naver NanumGothic, NanumMyeongjo, Naver NanumMyeongjo, NanumBrush, Naver NanumBrush, NanumPen, Naver NanumPen, Naver NanumGothicEco, NanumGothicEco, Naver NanumMyeongjoEco, NanumMyeongjoEco, Naver NanumGothicLight, NanumGothicLight, NanumBarunGothic, Naver NanumBarunGothic, NanumSquareRound, NanumBarunPen, MaruBuri, NanumSquareNeo.
