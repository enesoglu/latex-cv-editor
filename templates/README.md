# CV templates

Every project gets two files:

- `main.tex` holds the words. This is the only file a person edits.
- `cvstyle.sty` holds the look. All templates share the one in `templates/shared/`.

All templates use the same commands, so a person can change the look without typing the CV again:

```latex
\usepackage[design=simple, color=black]{cvstyle}
```

| Option | Values |
| --- | --- |
| `design` | `simple`, `graduate`, `professional`, `sidebar`, `formal`, `academic` |
| `color` | `black`, `blue`, `teal`, `green`, `red`, `purple`, or six hex digits such as `1F4E79` |
| `size` | `small`, `normal`, `large` |
| `paper` | `a4`, `letter` |

## Commands

Everything goes between `\begin{document}` and `\end{document}`. Any group may be empty.

| Command | Holds |
| --- | --- |
| `\name{}` `\jobtitle{}` `\email{}` `\phone{}` `\location{}` | The person |
| `\linkedin{}` `\github{}` `\orcid{}` `\website{}` | A full address or only the user name (the website needs its address) |
| `\photo{}` | Name of an uploaded picture. Printed by `formal` and `sidebar` |
| `\makeheader` | Prints the details above. Goes after them |
| `\section{Heading}` | A heading in any language. Plain text may follow |
| `\entry{What}{Where}{City}{Dates}` | A job, school, project or award. An `itemize` list may follow |
| `\detail{Label}{Text}` | One short line: a skill, a language, a certificate |
| `\publication{Authors}{Title}{Journal}{Year}` | Numbered automatically |
| `\begin{sidebar}` ... `\end{sidebar}` | Short sections. `design=sidebar` prints them in the side column, other designs in place |

## Typing

- `&`, `#`, `_`, `$` and `^` are ordinary letters inside the document. `\&` and the like work too.
- A percent sign prints when a letter or number touches it (`20%`, `%20`). With a space on both sides
  it starts a note, so write `20 \%`.
- `pdflatex` is the default. Text copied from its PDFs is cleaner than from `xelatex`. It cannot print Cyrillic,
  Greek or Arabic letters and leaves them out with a warning. For Cyrillic or Greek, use `xelatex` with
  `design=formal` or `design=sidebar`.

## Which design is safe for software that reads CVs

`simple` is the recommended one. It has one column of real text. The gap before a date is filled with spaces when
pdfLaTeX is used, so readers keep the date beside its job. `formal`, `graduate` and `academic` behave the same way.
`professional` has its dates in a left column, and one of the four readers tested lists them apart from the jobs.
`sidebar` has two columns, and some readers mix them. It is better for sending to a person. No layout can promise a
result in every application system.
