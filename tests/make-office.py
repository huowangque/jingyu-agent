"""Optional real-world Office fixtures for E2E_OFFICE (python-pptx, XlsxWriter, python-docx)."""
from pathlib import Path
from datetime import datetime
import sys
import xlsxwriter
import pptx
from docx import Document

out = Path(sys.argv[1])
out.mkdir(exist_ok=True, parents=True)
book = xlsxwriter.Workbook(out / "预算.xlsx")
sheet = book.add_worksheet("季度预算")
sheet.write_row(0, 0, ["项目", "日期", "金额", "完成率", "备注"])
sheet.write(1, 0, "第一批")
sheet.write_datetime(1, 1, datetime(2027, 3, 1), book.add_format({"num_format": "yyyy-mm-dd"}))
sheet.write_formula(1, 2, "=5100+200", None, 5300)
sheet.write(1, 3, 0.375, book.add_format({"num_format": "0.0%"}))
sheet.write(1, 4, "隐藏的列")
sheet.set_column("E:E", None, None, {"hidden": True})
sheet.write(2, 0, "隐藏的行")
sheet.set_row(2, None, None, {"hidden": True})
book.add_worksheet("草稿").hide()
book.get_worksheet_by_name("草稿").write(0, 0, "隐藏的表")
book.close()

slides = pptx.Presentation()
a = slides.slides.add_slide(slides.slide_layouts[0])
a.shapes.title.text = "产品结论"
a.notes_slide.notes_text_frame.text = "演讲者私人备注"
b = slides.slides.add_slide(slides.slide_layouts[0])
b.shapes.title.text = "隐藏页"
b._element.set("show", "0")
c = slides.slides.add_slide(slides.slide_layouts[0])
c.shapes.title.text = "初步调研"
s_list = slides.slides._sldIdLst
s_list.insert(0, s_list[-1])
s_list.insert(1, s_list[-1])
slides.save(out / "汇报.pptx")

doc = Document()
doc.add_heading("交付要点", 1)
p = doc.add_paragraph("可见任务")
p.add_run("不可见草稿").font.hidden = True
doc.save(out / "交付.docx")

