import type { LatexTemplate } from "./types";

export const DEFAULT_AGENTS_MD = `# AGENTS.md — Collaborative LaTeX Manuscript Rules

Rules for AI agents (Claude Code, Codex, AGY, Cursor) and collaborators editing this LaTeX project via MCP.

## 1. Collaboration Protocol (Lock -> Sync -> Write -> Release)
1. **Sync & lock**: Always call \`sync_before_edit\` before modifying any \`.tex\` or \`.bib\` file.
2. **Targeted edits**: Make minimal, scoped edits with \`edit_file\`; avoid reformatting untouched paragraphs.
3. **Compile & inspect**: Run \`compile_project\` and \`render_pdf_page\` to verify:
   - \`0\` LaTeX compilation errors and \`0\` undefined citations/references.
   - \`0\` \`Overfull \\hbox\` warnings on edited sections and tables.
4. **Release lock**: Always call \`release_lock\` promptly after finishing edits (or if aborting).

## 2. Writing & Formatting Conventions
- Keep notation consistent across sections and tables.
- Place table \`\\caption\` consistently and verify column widths fit within \`\\textwidth\`.
- Never fabricate citations, experimental numbers, or ablation results.
`;

export const LATEX_TEMPLATES: LatexTemplate[] = [
  {
    id: "article-en",
    name: "Academic Article (Standard)",
    description: "Clean single-column academic paper with BibTeX and section structure.",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[11pt,a4paper]{article}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,amsthm}
\\usepackage{graphicx}
\\usepackage{booktabs}
\\usepackage{hyperref}

\\title{Paper Title}
\\author{Author Name \\\\ Institution \\\\ \\texttt{author@example.com}}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
Write a concise summary of the problem, method, and main empirical findings here.
\\end{abstract}

\\input{sections/01_intro}
\\input{sections/02_method}

\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`,
      "sections/01_intro.tex": `\\section{Introduction}
Introduce the research problem and motivation here~\\cite{example2025}.
`,
      "sections/02_method.tex": `\\section{Method}
Describe the methodology and theoretical formulation here.
`,
      "references.bib": `@inproceedings{example2025,
  title     = {An Example Reference},
  author    = {Doe, Jane and Smith, John},
  booktitle = {Proceedings of the Example Conference},
  year      = {2025}
}
`,
    },
  },
  {
    id: "neurips",
    name: "NeurIPS Conference Paper",
    description: "NeurIPS-style preprint layout (single-column, 5.5in textwidth, natbib, booktabs).",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass{article}
\\usepackage[utf8]{inputenc}
\\usepackage[textwidth=5.5in,textheight=9in,centering]{geometry}
\\usepackage{booktabs}
\\usepackage{amsfonts,amsmath}
\\usepackage{microtype}
\\usepackage{xcolor}
\\usepackage{graphicx}
\\usepackage[numbers,sort&compress]{natbib}
\\usepackage{url}
\\usepackage{hyperref}

\\title{\\textbf{Your NeurIPS Paper Title}}
\\author{
  Anonymous Author(s) \\\\
  Affiliation \\\\
  \\texttt{email@institution.edu}
}
\\date{}

\\begin{document}
\\maketitle

\\begin{abstract}
The abstract paragraph should be indented 1/2~inch on both the left- and right-hand margins.
Summarize your core contribution and headline results in 4--6 sentences.
\\end{abstract}

\\section{Introduction}
State the problem, why existing approaches fall short, and your key insight~\\cite{vaswani2017attention}.

\\section{Method}
Present your method clearly.

\\section{Experiments}
Report main results in Table~\\ref{tab:main}.

\\begin{table}[t]
\\centering
\\caption{Main experimental comparison across benchmarks.}
\\label{tab:main}
\\begin{tabular}{lcc}
\\toprule
Method & Benchmark A & Benchmark B \\\\
\\midrule
Baseline & 72.4 & 68.1 \\\\
\\textbf{Ours} & \\textbf{81.2} & \\textbf{76.8} \\\\
\\bottomrule
\\end{tabular}
\\end{table}

\\section{Conclusion}
Summarize findings and limitations.

\\bibliographystyle{plainnat}
\\bibliography{references}
\\end{document}
`,
      "references.bib": `@inproceedings{vaswani2017attention,
  title     = {Attention Is All You Need},
  author    = {Vaswani, Ashish and Shazeer, Noam and Parmar, Niki and others},
  booktitle = {Advances in Neural Information Processing Systems},
  year      = {2017}
}
`,
    },
  },
  {
    id: "icml",
    name: "ICML Two-Column Paper",
    description: "Two-column ML conference layout modeled after ICML proceedings.",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[twocolumn,10pt]{article}
\\usepackage[margin=0.75in,columnsep=0.25in]{geometry}
\\usepackage{times}
\\usepackage{amsmath,amssymb}
\\usepackage{booktabs}
\\usepackage{graphicx}
\\usepackage[numbers,sort&compress]{natbib}
\\usepackage{hyperref}

\\title{\\textbf{Your ICML Paper Title}}
\\author{Anonymous Authors \\\\ Preliminary version}
\\date{}

\\begin{document}
\\maketitle

\\begin{abstract}
Concise abstract describing the motivation, approach, and key empirical results.
\\end{abstract}

\\section{Introduction}
Write your introduction here~\\cite{example2025}.

\\section{Proposed Approach}
Write your method here.

\\section{Experiments}
Write your evaluation here.

\\bibliographystyle{plainnat}
\\bibliography{references}
\\end{document}
`,
      "references.bib": `@article{example2025,
  title   = {Example ML Paper},
  author  = {Author, First},
  journal = {arXiv preprint arXiv:2501.00001},
  year    = {2025}
}
`,
    },
  },
  {
    id: "cvpr",
    name: "CVPR Two-Column Paper",
    description: "Two-column computer vision conference layout (CVPR / ICCV style).",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[10pt,twocolumn,letterpaper]{article}
\\usepackage[margin=0.75in,columnsep=0.3125in]{geometry}
\\usepackage{times}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{booktabs}
\\usepackage[breaklinks,colorlinks]{hyperref}

\\title{\\textbf{Your CVPR Paper Title}}
\\author{Anonymous CVPR Submission}
\\date{}

\\begin{document}
\\maketitle

\\begin{abstract}
Summarize the vision task, proposed architecture, and benchmark gains.
\\end{abstract}

\\section{Introduction}
Introduce the computer vision task and contributions~\\cite{he2016deep}.

\\section{Related Work}
Discuss prior work.

\\section{Method}
Describe the architecture and training objective.

\\section{Experiments}
Present quantitative and qualitative comparisons.

\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`,
      "references.bib": `@inproceedings{he2016deep,
  title     = {Deep Residual Learning for Image Recognition},
  author    = {He, Kaiming and Zhang, Xiangyu and Ren, Shaoqing and Sun, Jian},
  booktitle = {CVPR},
  year      = {2016}
}
`,
    },
  },
  {
    id: "ieeetran",
    name: "IEEEtran Conference / Journal",
    description: "Standard IEEE two-column technical paper template.",
    engine: "pdflatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[conference]{IEEEtran}
\\usepackage{amsmath,amssymb,amsfonts}
\\usepackage{graphicx}
\\usepackage{booktabs}
\\usepackage{hyperref}

\\title{Your IEEE Technical Paper Title}
\\author{\\IEEEauthorblockN{First Author, Second Author}
\\IEEEauthorblockA{Department of Computer Science \\\\ Email: author@example.com}}

\\begin{document}
\\maketitle

\\begin{abstract}
State the problem, proposed solution, and key quantitative outcomes.
\\end{abstract}

\\section{Introduction}
Provide background and motivation~\\cite{shannon1948mathematical}.

\\section{System Design}
Detail the architecture and implementation.

\\section{Evaluation}
Discuss experimental setup and results.

\\section{Conclusion}
Conclude with future directions.

\\bibliographystyle{IEEEtran}
\\bibliography{references}
\\end{document}
`,
      "references.bib": `@article{shannon1948mathematical,
  title   = {A Mathematical Theory of Communication},
  author  = {Shannon, Claude E.},
  journal = {Bell System Technical Journal},
  volume  = {27},
  pages   = {379--423},
  year    = {1948}
}
`,
    },
  },
  {
    id: "chinese-xelatex",
    name: "中文学术论文 (XeLaTeX)",
    description: "基于 ctexart 的中文论文模板，默认使用 XeLaTeX 编译。",
    engine: "xelatex",
    mainFile: "main.tex",
    files: {
      "main.tex": `\\documentclass[11pt,a4paper]{ctexart}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{graphicx}
\\usepackage{booktabs}
\\usepackage{hyperref}

\\title{\\textbf{中文学术论文标题}}
\\author{作者姓名 \\\\ 所属单位}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
在此处撰写论文摘要，简明概括研究背景、核心方法与主要实验结论。
\\end{abstract}

\\section{引言}
介绍研究问题与动机~\\cite{example2025zh}。

\\section{方法}
详细阐述本文提出的方法与模型设计。

\\section{实验与分析}
汇报实验设置、主实验结果及消融实验。

\\section{结论}
总结全文工作与未来展望。

\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`,
      "references.bib": `@article{example2025zh,
  title   = {中文参考文献示例},
  author  = {张三 and 李四},
  journal = {计算机学报},
  year    = {2025}
}
`,
    },
  },
];

export function getTemplateById(id: string): LatexTemplate | undefined {
  return LATEX_TEMPLATES.find(t => t.id === id);
}
