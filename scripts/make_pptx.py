"""Build the shipped PowerPoint templates (presets/) and a PPTX test fixture.

Run: PYTHONPATH=<dir with python-pptx> python3 scripts/make_pptx.py
"""
import os
from pptx import Presentation
from pptx.util import Mm, Pt
from pptx.enum.shapes import MSO_SHAPE
from pptx.dml.color import RGBColor
from lxml import etree

HERE = os.path.dirname(__file__)
NS = {"a": "http://schemas.openxmlformats.org/drawingml/2006/main", "p": "http://schemas.openxmlformats.org/presentationml/2006/main"}


def set_defaults(prs, font="Arial", size_pt=7):
    """Default text: Arial 7 pt, so 7 pt in PowerPoint is 7 pt in print."""
    root = prs.part._element
    for defrpr in root.iter("{%s}defRPr" % NS["a"]):
        defrpr.set("sz", str(size_pt * 100))
        latin = defrpr.find("a:latin", NS)
        if latin is None:
            latin = etree.SubElement(defrpr, "{%s}latin" % NS["a"])
        latin.set("typeface", font)
    theme = prs.slide_master.part.part_related_by(
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme")
    t = etree.fromstring(theme.blob)
    for tag in ("majorFont", "minorFont"):
        for el in t.iter("{%s}%s" % (NS["a"], tag)):
            el.find("a:latin", NS).set("typeface", font)
    theme._blob = etree.tostring(t, xml_declaration=True, encoding="UTF-8", standalone=True)


def template(width_mm, height_mm, name):
    prs = Presentation()
    prs.slide_width, prs.slide_height = Mm(width_mm), Mm(height_mm)
    set_defaults(prs)
    slide = prs.slides.add_slide(prs.slide_layouts[6])  # blank
    tb = slide.shapes.add_textbox(Mm(0), Mm(0), Mm(6), Mm(5))
    tb.name = "Panel letter A"
    r = tb.text_frame.paragraphs[0].add_run()
    r.text = "A"
    r.font.size, r.font.bold, r.font.name = Pt(8), True, "Arial"
    notes = slide.notes_slide.notes_text_frame
    notes.text = (f"FigureForge 2 template: slide is {width_mm} mm wide = final figure width, so sizes are final.\n"
                  "Text: Arial 7 pt axis titles, 6 pt tick labels/legends/annotations, 8 pt bold panel letters.\n"
                  "Lines: 0.5 pt axes and ticks, 0.75 pt data lines, ticks 2 mm outward.\n"
                  "Insert Prism graphs as EMF or PDF (Insert > Picture), not copy-paste.\n"
                  "Name groups in the Selection Pane (e.g. 'Model', 'Western blot'); FigureForge uses the names for Illustrator layers.\n"
                  "Export: File > Save As > PDF, one slide per figure. Drop the PDF (and this PPTX) into FigureForge 2.")
    prs.save(os.path.join(HERE, "..", "presets", name))


template(175, 230, "FigureForge_template_175mm.pptx")
template(85, 230, "FigureForge_template_85mm.pptx")

# Fixture: PPTX matching tests/fixtures/fig3_schematic.pdf (85 x 50 mm).
prs = Presentation()
prs.slide_width, prs.slide_height = Mm(85), Mm(50)
slide = prs.slides.add_slide(prs.slide_layouts[6])
grp = slide.shapes.add_group_shape()
grp.name = "Signaling cascade"
for x, y, s in [(5, 30, "Receptor"), (35, 30, "Kinase"), (62, 30, "Nucleus")]:
    shp = grp.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Mm(x - 0.5), Mm(50 - y - 9.5), Mm(19), Mm(10))
    shp.name = s + " box"
    shp.text_frame.text = s
    shp.text_frame.paragraphs[0].runs[0].font.size = Pt(7)
pic_like = slide.shapes.add_shape(MSO_SHAPE.ROUNDED_RECTANGLE, Mm(29.5), Mm(50 - 18.5), Mm(26), Mm(11))
pic_like.name = "Outlined label"
pic_like.fill.solid()
pic_like.fill.fore_color.rgb = RGBColor(255, 0, 0)
prs.save(os.path.join(HERE, "..", "tests", "fixtures", "fig3_schematic.pptx"))
print("ok")
