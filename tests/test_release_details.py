import csv
from pathlib import Path
import struct
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from uuid import UUID

from release_details import analyze_release, object_sizes, pe_sections, write_sizes


class ReleaseDetailsTest(unittest.TestCase):
    def test_windows_uses_raw_section_bytes_and_checks_debug_identity(self):
        image = bytearray(512)
        image[:2] = b'MZ'
        struct.pack_into('<I', image, 0x3c, 64)
        struct.pack_into('<4sHH', image, 64, b'PE\0\0', 0x8664, 1)
        struct.pack_into('<8sIIII', image, 88, b'.data', 1024, 4096, 100, 256)
        guid = UUID('01234567-89ab-cdef-0123-456789abcdef')
        image.extend(b'RSDS' + guid.bytes_le + struct.pack('<I', 1))
        sections = pe_sections(image)
        self.assertEqual(sections, [('.data', 100)])
        dump = (f'Age: 1\nGUID: {{{guid}}}\nMod 0007 | `src\\widget.cpp.4.o`:\n'
                'Section Contributions\nSC[.data] | mod = 7, 0001:0080, size = 200, data crc = 0')
        self.assertEqual(object_sizes(image, sections, dump), {'widget.cpp': 20, '[Unattributed .data]': 80})
        with self.assertRaisesRegex(ValueError, 'does not match'):
            object_sizes(image, sections, dump.replace('Age: 1', 'Age: 2'))
        with self.assertRaisesRegex(ValueError, 'Overlapping'):
            object_sizes(image, sections, dump + '\nmod = 7, 0001:0090, size = 5')

    def test_incomplete_breakdown_cannot_replace_published_data(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / 'summary.csv'
            write_sizes(path, 'section', {'Code': 90, 'Data': 10}, 100)
            original = path.read_bytes()
            with self.assertRaises(ValueError):
                write_sizes(path, 'section', {'Code': 80}, 100)
            self.assertEqual(path.read_bytes(), original)

    @patch('release_details.subprocess.run')
    @patch('release_details.download')
    def test_linux_missing_build_id_keeps_sections_and_rejects_another_binary(self, download, run):
        def fetch(build, platform, filename, dest):
            dest.write_bytes(b'engine')
            return True

        download.side_effect = fetch
        run.side_effect = [
            subprocess.CompletedProcess([], 0, 'sections,vmsize,filesize\n.text,10,5\n.data,5,1\n', ''),
            subprocess.CompletedProcess([], 1, '', 'file has no build ID, cannot be used as a debug file'),
        ]
        build = {'version': '2.0.0', 'sha1': 'a' * 40}
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            output = root / '2.0.0.csv'
            args = (output, root, None)
            item = analyze_release(build, 'x86_64-linux', 6, *args)
            self.assertEqual(item, {**build, 'size': 6, 'summary': 'sections'})
            with output.open() as source:
                self.assertEqual(list(csv.reader(source)), [['section', 'filesize'], ['.text', '5'], ['.data', '1']])
            with self.assertRaisesRegex(ValueError, 'No archived binary matches'):
                analyze_release(build, 'x86_64-linux', 7, *args)
            self.assertEqual(run.call_count, 2)


if __name__ == '__main__':
    unittest.main()
