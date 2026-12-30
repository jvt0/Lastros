"""Gera somente extratos sintéticos para o ensaio local no Chrome."""
import sys
from datetime import date
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles.numbers import BUILTIN_FORMATS

dest = Path(sys.argv[1])
dest.mkdir(exist_ok=True)
for name, fmt in [('simples', None), ('brl', '[$R$-416]#,##0.00'),
                  ('dolar', BUILTIN_FORMATS[7]), ('ano', 'yyyy'), ('ambiguo', 'General')]:
    book = Workbook()
    sheet = book.active
    sheet.append(['Data', 'Descrição', 'Valor', 'Tipo de lançamento'])
    sheet.append(['17/03/2025', 'Pagamento', 100, 'Saída'])
    if fmt:
        sheet.append([date(2025, 3, 18), 'Recebimento', -50, 'Entrada'])
        if name == 'ambiguo':
            sheet['D2'], sheet['D3'] = 'Pix', 'TED'
        elif name == 'ano':
            sheet['C3'].value = 45678
            sheet['D3'] = 'Saída'
            sheet['C3'].number_format = fmt
        else:
            sheet['C3'].number_format = fmt
    book.save(dest / (name + '.xlsx'))
