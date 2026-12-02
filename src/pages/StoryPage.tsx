import React from 'react';
import { Link } from 'react-router-dom';
import { useLanguage } from '../i18n/LanguageContext';
import { useMarketSettings } from '../utils/useMarketSettings';
import { useSeoMeta } from '../hooks/useSeoMeta';
import {
  Quote,
  TrendingDown,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  Scale,
  Award,
  ArrowRight,
  Send,
} from 'lucide-react';

export const StoryPage: React.FC = () => {
  const { language } = useLanguage();
  const marketSettings = useMarketSettings();

  useSeoMeta({
    title:
      language === 'ru'
        ? 'История и миссия DomExit — Защита капитала дольщиков'
        : 'Story & Mission of DomExit — Protecting Buyer Capital',
    description:
      language === 'ru'
        ? 'Почему появилась платформа DomExit, модель тройного выигрыша (Triple Win) и 3 институциональных принципа выхода из рассрочек ДДУ.'
        : 'Why DomExit was founded, our Triple Win model, and 3 institutional principles of clean DDU assignment.',
    canonicalPath: '/story',
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'AboutPage',
      name: language === 'ru' ? 'История и миссия DomExit' : 'Story & Mission of DomExit',
      url: 'https://domexit.ru/story',
    },
  });
  const safeCbrKeyRate = Number.isFinite(Number(marketSettings?.cbrKeyRatePercent))
    ? Number(marketSettings.cbrKeyRatePercent)
    : 14;
  const safeFamilyRate = Number.isFinite(Number(marketSettings?.familyMortgageRatePercent))
    ? Number(marketSettings.familyMortgageRatePercent)
    : 6;
  const safeDevPenalty = Number.isFinite(Number(marketSettings?.developerPenaltyPercent))
    ? Number(marketSettings.developerPenaltyPercent)
    : 15;

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      
      {/* 1. Founder's Executive Banner (Bright Light Theme) */}
      <section className="bg-white text-slate-900 pt-14 pb-20 border-b border-slate-200/80">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-12 items-center">
            
            {/* Left: Founder Card */}
            <div className="lg:col-span-5 space-y-4">
              <div className="bg-slate-50 border border-slate-200/90 rounded-3xl p-6 shadow-sm relative overflow-hidden text-center sm:text-left">
                <div className="w-28 h-28 rounded-2xl bg-gradient-to-tr from-emerald-500 to-sky-600 mx-auto sm:mx-0 p-1 mb-4 shadow-md">
                  <div className="w-full h-full bg-emerald-600 rounded-[14px] flex items-center justify-center font-black text-3xl text-white">
                    АВ
                  </div>
                </div>

                <div className="space-y-1">
                  <h3 className="text-xl font-bold text-slate-900">Александр Васильев</h3>
                  <p className="text-xs text-emerald-700 font-semibold">
                    Основатель платформы DomExit • Экс-директор по развитию девелопмента
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3 pt-6 mt-4 border-t border-slate-200 text-left">
                  <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-xs">
                    <span className="text-lg font-black text-slate-900 block">12+ лет</span>
                    <span className="text-[11px] text-slate-500">в девелопменте и PropTech</span>
                  </div>
                  <div className="bg-white p-3 rounded-xl border border-slate-200 shadow-xs">
                    <span className="text-lg font-black text-emerald-600 block">7 регионов РФ</span>
                    <span className="text-[11px] text-slate-500">эскроу и реестр 214-ФЗ</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Right: The Question & Quote */}
            <div className="lg:col-span-7 space-y-6">
              
              <span className="inline-flex items-center space-x-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-700">
                <Quote className="w-3.5 h-3.5" />
                <span>
                  {language === 'ru'
                    ? 'История началась с простого вопроса...'
                    : 'It started with one simple question...'}
                </span>
              </span>

              <h1 className="text-3xl sm:text-4xl lg:text-5xl font-black text-slate-950 tracking-tight leading-tight">
                {language === 'ru'
                  ? 'История и миссия DomExit'
                  : 'The Story & Mission of DomExit'}
              </h1>

              <blockquote className="text-xl sm:text-2xl font-extrabold text-slate-900 leading-snug tracking-tight">
                «Почему человек должен терять миллионы рублей своих сбережений только потому, что больше не может продолжать платить рассрочку?»
              </blockquote>

              <div className="bg-slate-50 border-l-4 border-emerald-500 p-5 rounded-r-2xl text-xs sm:text-sm text-slate-700 leading-relaxed space-y-2 border-y border-r border-slate-200/60">
                <p>
                  {language === 'ru'
                    ? `Рынок новостроек Санкт-Петербурга и Москвы переживает тектонический сдвиг. В 2023–2024 годах тысячи семей приобрели квартиры в рассрочку от застройщиков в надежде перейти на ипотеку перед вводом дома. Но взлет ключевой ставки до ${safeCbrKeyRate}% закрыл эту возможность.`
                    : `The primary real estate market in St. Petersburg and Moscow is experiencing a tectonic shift. Thousands of families bought apartments on installments hoping to switch to mortgages, but key rate hikes to ${safeCbrKeyRate}% closed this door.`}
                </p>
                <p>
                  {language === 'ru'
                    ? `Стандартный рынок предлагал лишь два губительных пути: потерять ${safeDevPenalty}% штрафа при расторжении с девелопером или месяцами безуспешно продавать лот на Авито. Мы создали DomExit как третий — честный и математически безупречный путь.`
                    : `The standard market offered only two destructive paths: lose a ${safeDevPenalty}% cancellation penalty to the developer or wait months on Avito. We built DomExit as the institutional third way.`}
                </p>
              </div>

              <div className="flex flex-wrap gap-3 pt-2">
                <a
                  href="#manifesto"
                  className="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all"
                >
                  Читать манифест рынка
                </a>
                <a
                  href="#principles"
                  className="px-5 py-3 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-800 font-bold text-xs border border-slate-200 transition-colors"
                >
                  3 принципа платформы
                </a>
              </div>

            </div>

          </div>

        </div>
      </section>

      {/* 2. Market Crisis Anatomy & Triple-Win Model */}
      <section id="manifesto" className="py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
        
        <div className="text-center max-w-3xl mx-auto space-y-3">
          <span className="text-xs font-bold uppercase tracking-wider text-rose-600 bg-rose-50 border border-rose-200 px-3 py-1 rounded-full">
            Анализ рынка недвижимости 2024–2026
          </span>
          <h2 className="text-2xl sm:text-4xl font-black text-slate-950 tracking-tight">
            Анатомия кризиса рассрочек и рождение честной альтернативы
          </h2>
          <p className="text-sm text-slate-600">
            Почему традиционные инструменты риелторов больше не работают в сегменте строящегося жилья
          </p>
        </div>

        {/* 2 Problem Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
          
          <div className="bg-white rounded-3xl border border-slate-200 p-8 shadow-sm space-y-4">
            <div className="flex items-center space-x-2 text-rose-600">
              <TrendingDown className="w-5 h-5" />
              <span className="text-xs font-bold uppercase tracking-wider">ФАКТОР 01</span>
            </div>
            <h3 className="text-xl font-bold text-slate-950">
              «Ловушка переходного периода»
            </h3>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              {language === 'ru'
                ? `Девелоперы массово выдавали программы «10/90» и «20/80» с отсрочкой основного платежа до конца 2025–2026 годов. При текущей рыночной ставке ${safeCbrKeyRate}% (в сравнении с субсидированной ${safeFamilyRate}%) рефинансировать этот остаток в базовую ипотеку для большинства покупателей стало невозможно: платеж вырос кратно.`
                : `Developers widely issued delayed payment plans. With market rates at ${safeCbrKeyRate}% compared to subsidized ${safeFamilyRate}%, refinancing became impossible for most buyers.`}
            </p>
          </div>

          <div className="bg-white rounded-3xl border border-slate-200 p-8 shadow-sm space-y-4">
            <div className="flex items-center space-x-2 text-amber-600">
              <AlertTriangle className="w-5 h-5" />
              <span className="text-xs font-bold uppercase tracking-wider">ФАКТОР 02</span>
            </div>
            <h3 className="text-xl font-bold text-slate-950">
              «Тупик стандартного рынка»
            </h3>
            <p className="text-xs sm:text-sm text-slate-600 leading-relaxed">
              {language === 'ru'
                ? `При попытке расторгнуть договор девелопер удерживает до ${safeDevPenalty}% от полной стоимости квартиры (штраф 1.5–3 млн рублей) и затягивает возврат остатка на 6–18 месяцев. DomExit решает это через 100% возврат за 7–14 дней.`
                : `Developers retain up to ${safeDevPenalty}% cancellation penalties and delay refunds. DomExit resolves this via 100% cash refund in 7-14 days.`}
            </p>
          </div>

        </div>

        {/* Wide Emerald Triple-Win Solution Banner */}
        <div className="bg-gradient-to-r from-emerald-600 to-teal-700 text-white rounded-3xl p-8 sm:p-12 shadow-2xl space-y-6">
          <div className="max-w-3xl space-y-2">
            <span className="text-xs font-black uppercase tracking-widest bg-emerald-950/40 px-3 py-1 rounded-full text-emerald-200">
              НАШЕ РЕШЕНИЕ
            </span>
            <h3 className="text-2xl sm:text-3xl font-black text-white">
              МОДЕЛЬ ТРОЙНОГО ВЫИГРЫША (TRIPLE WIN)
            </h3>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-6 pt-4 text-xs sm:text-sm">
            <div className="bg-emerald-950/30 backdrop-blur-md rounded-2xl p-5 border border-emerald-400/20 space-y-2">
              <span className="text-emerald-300 font-bold uppercase text-[11px] block">Выигрыш продавца</span>
              <h4 className="font-bold text-white text-base">100% Возврат средств</h4>
              <p className="text-emerald-100 leading-relaxed">
                Получает ровно ту сумму, которую перечислил застройщику. 0% комиссий, 0% удержаний, деньги на руках через 7–14 дней.
              </p>
            </div>

            <div className="bg-emerald-950/30 backdrop-blur-md rounded-2xl p-5 border border-emerald-400/20 space-y-2">
              <span className="text-emerald-300 font-bold uppercase text-[11px] block">Выигрыш покупателя</span>
              <h4 className="font-bold text-white text-base">Старая цена 2023–2024 гг.</h4>
              <p className="text-emerald-100 leading-relaxed">
                Покупает проверенную квартиру на 20%–30% дешевле текущего прайса девелопера с сохранением первоначального графика рассрочки.
              </p>
            </div>

            <div className="bg-emerald-950/30 backdrop-blur-md rounded-2xl p-5 border border-emerald-400/20 space-y-2">
              <span className="text-emerald-300 font-bold uppercase text-[11px] block">Выигрыш девелопера</span>
              <h4 className="font-bold text-white text-base">Платежеспособный дольщик</h4>
              <p className="text-emerald-100 leading-relaxed">
                Застройщик избегает дефолта по эскроу-счету, судебных издержек и получает финансово надежного нового участника строительства.
              </p>
            </div>
          </div>
        </div>

      </section>

      {/* 3. Three Institutional Principles */}
      <section id="principles" className="py-20 bg-white border-t border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
          
          <div className="text-center max-w-2xl mx-auto space-y-2">
            <h2 className="text-2xl sm:text-3xl font-black text-slate-950 tracking-tight">
              Три институциональных принципа DomExit
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              Непреложные правила работы, которые защищают каждого участника платформы
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
            
            <div className="bg-slate-50 rounded-3xl p-8 border border-slate-200 space-y-3">
              <span className="w-10 h-10 rounded-2xl bg-emerald-500 text-slate-950 font-black flex items-center justify-center text-sm">
                01
              </span>
              <h3 className="text-lg font-bold text-slate-950">
                0% наценок и скрытых комиссий
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Мы категорически запрещаем искусственное завышение стоимости. Цена квартиры в договоре цессии строго равна сумме фактически внесенных денег плюс остаток задолженности перед застройщиком.
              </p>
            </div>

            <div className="bg-slate-50 rounded-3xl p-8 border border-slate-200 space-y-3">
              <span className="w-10 h-10 rounded-2xl bg-emerald-500 text-slate-950 font-black flex items-center justify-center text-sm">
                02
              </span>
              <h3 className="text-lg font-bold text-slate-950">
                100% документальная верификация (5 разделов 214-ФЗ / 127-ФЗ)
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Ни один лот не публикуется на витрине без комплексного скоринга по базам ЕФРСБ, ФССП, НБКИ, проверки использования маткапитала и нотариального согласия супругов.
              </p>
            </div>

            <div className="bg-slate-50 rounded-3xl p-8 border border-slate-200 space-y-3">
              <span className="w-10 h-10 rounded-2xl bg-emerald-500 text-slate-950 font-black flex items-center justify-center text-sm">
                03
              </span>
              <h3 className="text-lg font-bold text-slate-950">
                Безопасность сделок (Эскроу и аккредитивы)
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                Все финансовые потоки проходят исключительно через номинальные счета и аккредитивы ПАО Сбербанк и ВТБ. Раскрытие средств продавцу происходит строго после электронной регистрации Росреестра.
              </p>
            </div>

          </div>

        </div>
      </section>

      {/* 4. Key Milestones Timeline */}
      <section className="py-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 space-y-12">
        
        <div className="text-center max-w-2xl mx-auto space-y-2">
          <h2 className="text-2xl sm:text-3xl font-black text-slate-950 tracking-tight">
            Ключевые вехи развития
          </h2>
          <p className="text-xs sm:text-sm text-slate-600">
            От юридического эксперимента до федерального стандарта переуступки
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-2 shadow-sm">
            <span className="text-emerald-600 font-black text-lg">2023 год</span>
            <h3 className="text-sm font-bold text-slate-900">Идея и юридический протокол</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Разработка правового регламента цессии при рассрочках с ведущими юристами Санкт-Петербурга. Первые 50 тестовых выходов без штрафов.
            </p>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-2 shadow-sm">
            <span className="text-emerald-600 font-black text-lg">2024 год</span>
            <h3 className="text-sm font-bold text-slate-900">Запуск платформы и 500 сделок</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Прямая интеграция со шлюзами Росреестра и аккредитивами Сбербанка. Запуск единого сервиса безопасных расчетов и алгоритмического подбора переуступок.
            </p>
          </div>

          <div className="bg-white rounded-2xl border border-slate-200 p-6 space-y-2 shadow-sm">
            <span className="text-emerald-600 font-black text-lg">2025–2026 гг.</span>
            <h3 className="text-sm font-bold text-slate-900">Федеральный контур — 7 регионов РФ</h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Единый стандарт 5-ступенчатого правового аудита (214-ФЗ / 127-ФЗ), подписание ПЭП по 63-ФЗ и безопасные расчёты через аккредитивы и СБР банков-партнёров.
            </p>
          </div>
        </div>

        {/* Bottom Contact Banner */}
        <div className="bg-gradient-to-r from-emerald-50 via-teal-50 to-sky-50 border border-emerald-200 rounded-3xl p-8 sm:p-10 flex flex-col sm:flex-row items-center justify-between gap-6 shadow-sm">
          <div className="space-y-1 text-center sm:text-left">
            <h3 className="text-xl font-bold text-slate-900">Обсудить сотрудничество или предложить лот</h3>
            <p className="text-xs text-slate-600">
              Работаем с дольщиками, семейными офисами, банками и застройщиками
            </p>
          </div>
          <div className="flex items-center space-x-3">
            <Link
              to="/sellers"
              className="px-5 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-md shadow-emerald-600/20 transition-all"
            >
              Предложить квартиру (0%)
            </Link>
            <Link
              to="/opportunities"
              className="px-5 py-3 rounded-xl bg-white hover:bg-slate-50 text-slate-800 font-bold text-xs border border-slate-200 shadow-xs transition-all"
            >
              Каталог квартир
            </Link>
          </div>
        </div>

      </section>

    </div>
  );
};
