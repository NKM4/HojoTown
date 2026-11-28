import importlib.util
from pathlib import Path
import tempfile
import unittest
from email.message import EmailMessage

spec = importlib.util.spec_from_file_location('reader', Path(__file__).with_name('mac-mail-read.py'))
reader = importlib.util.module_from_spec(spec)
spec.loader.exec_module(reader)


class MailBodyTests(unittest.TestCase):
    def check_message(self, message):
        data = message.as_bytes()
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / '1.emlx'
            path.write_bytes(str(len(data)).encode() + b'\n' + data + b'\n<plist/>')
            return reader.body_matches(path)

    def test_mime_encoded_japanese_body(self):
        message = EmailMessage()
        message.set_content('クリップスコープの掲載相談です。', charset='utf-8', cte='base64')
        self.assertTrue(self.check_message(message))

    def test_html_alternative(self):
        message = EmailMessage()
        message.set_content('掲載の相談')
        message.add_alternative('<a href="https://clipscope-night.duckdns.org">対象サイト</a>', subtype='html')
        self.assertTrue(self.check_message(message))

    def test_unrelated_mail_and_attachment_do_not_match(self):
        message = EmailMessage()
        message.set_content('Night saleのお知らせ')
        message.add_attachment(b'CLIPSCOPE', maintype='text', subtype='plain', filename='unrelated.txt')
        self.assertFalse(self.check_message(message))


if __name__ == '__main__':
    unittest.main()
