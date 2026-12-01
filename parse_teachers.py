#!/usr/bin/env python3
"""Экспорт руководителей кафедр ИПФ из официального телефонного справочника ПГНИУ.

Важно: страница-источник содержит декана и заведующих кафедрами, а не полный
актуальный список всех преподавателей и не их персональные страницы. Скрипт
не придумывает дисциплины, фото или URL профилей: эти поля оставляются пустыми.

Установка:
    python -m pip install requests beautifulsoup4

Запуск из корня репозитория:
    python parse_teachers.py

Другой источник/путь результата:
    python parse_teachers.py --url https://www.psu.ru/ru/contacts/telefonnyi-spravochnik \
        --output data/teachers.json
"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sys
from pathlib import Path
from typing import Iterable

import requests
from bs4 import BeautifulSoup

DEFAULT_URL = "https://www.psu.ru/ru/contacts/telefonnyi-spravochnik"
FACULTY_HEADING = "Историко-политологический факультет"
STOP_HEADINGS = (
    "Колледж профессионального образования",
    "Контрактная служба",
    "Лицей ПГНИУ",
    "Минералогический музей",
)
ROLE_LABELS = {
    "Декан": "Декан",
    "Заведующий кафедрой": "Заведующий кафедрой",
    "Заведующая кафедрой": "Заведующая кафедрой",
    "И.о. заведующего кафедрой": "И.о. заведующего кафедрой",
}
NAME_RE = re.compile(
    r"^[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?"
    r"(?:\s+[А-ЯЁ][а-яё]+(?:-[А-ЯЁ][а-яё]+)?){1,2}$"
)


def clean_lines(html: str) -> list[str]:
    soup = BeautifulSoup(html, "html.parser")
    for node in soup(["script", "style", "noscript", "svg"]):
        node.decompose()
    return [re.sub(r"\s+", " ", line).strip() for line in soup.get_text("\n").splitlines() if line.strip()]


def extract_faculty_lines(lines: list[str]) -> list[str]:
    start = next((i for i, line in enumerate(lines) if FACULTY_HEADING.casefold() in line.casefold()), None)
    if start is None:
        raise ValueError(f"Не найден блок «{FACULTY_HEADING}» на странице-источнике.")

    section: list[str] = []
    for line in lines[start:]:
        if section and any(line.casefold().startswith(marker.casefold()) for marker in STOP_HEADINGS):
            break
        section.append(line)
    if len(section) < 5:
        raise ValueError("Блок факультета найден, но в нём слишком мало текста для разбора.")
    return section


def find_next_person(lines: list[str], start: int) -> str | None:
    # Между должностью и ФИО могут находиться адрес/телефон, поэтому смотрим несколько строк.
    for candidate in lines[start + 1 : start + 7]:
        if NAME_RE.fullmatch(candidate):
            return candidate
        if candidate.startswith("Кафедра ") or candidate in ROLE_LABELS:
            break
    return None


def stable_id(name: str, department: str) -> str:
    digest = hashlib.sha1(f"{name}|{department}".encode("utf-8")).hexdigest()[:10]
    return f"ipf-{digest}"


def parse_people(section_lines: Iterable[str], source_url: str) -> list[dict]:
    lines = list(section_lines)
    people: list[dict] = []
    seen: set[tuple[str, str]] = set()
    current_department = "Деканат"

    for index, line in enumerate(lines):
        if line.startswith("Кафедра "):
            current_department = line
            continue
        if line == "Деканат":
            current_department = "Деканат"
            continue
        if line not in ROLE_LABELS:
            continue

        name = find_next_person(lines, index)
        if not name:
            continue
        department = "Деканат" if line == "Декан" else current_department
        key = (name, department)
        if key in seen:
            continue
        seen.add(key)
        people.append({
            "id": stable_id(name, department),
            "fullName": name,
            "department": department,
            "subjects": [],
            "psuUrl": "",
            "photo": "",
            "description": f"{ROLE_LABELS[line]} (по телефонному справочнику ПГНИУ). Добавьте краткую информацию после проверки.",
            "lifehacks": [],
            "position": ROLE_LABELS[line],
            "sourceUrl": source_url,
        })
    return people


def main() -> int:
    parser = argparse.ArgumentParser(description="Выгружает опубликованных руководителей ИПФ из справочника ПГНИУ.")
    parser.add_argument("--url", default=DEFAULT_URL, help="Официальная HTML-страница ПГНИУ")
    parser.add_argument("--output", default=str(Path(__file__).resolve().parent / "data" / "teachers.json"), help="Путь к JSON-результату")
    args = parser.parse_args()

    try:
        response = requests.get(
            args.url,
            timeout=25,
            headers={"User-Agent": "Mozilla/5.0 (compatible; IPFStudentGuide/1.0; +https://www.psu.ru/)"},
        )
        response.raise_for_status()
        response.encoding = response.apparent_encoding or response.encoding
        lines = clean_lines(response.text)
        faculty_lines = extract_faculty_lines(lines)
        people = parse_people(faculty_lines, args.url)
        if not people:
            raise ValueError("В блоке факультета не удалось найти ФИО рядом с должностями декана/заведующих кафедрами.")

        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(people, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

        print(f"Сохранено записей: {len(people)}")
        print(f"Файл: {output_path}")
        print("\nВыгружены только опубликованные руководители подразделений.")
        print("Поля subjects, psuUrl и photo оставлены пустыми: заполните их вручную после проверки официальных профилей.")
        print("Это не полный список преподавателей ИПФ.")
        return 0
    except requests.RequestException as exc:
        print(f"Ошибка загрузки страницы: {exc}", file=sys.stderr)
        return 2
    except (ValueError, OSError) as exc:
        print(f"Ошибка обработки: {exc}", file=sys.stderr)
        return 3


if __name__ == "__main__":
    raise SystemExit(main())
