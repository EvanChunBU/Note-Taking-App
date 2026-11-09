
declare module "html2pdf.js" {
  export interface Html2PdfOptions {
    margin?: number | number[];
    filename?: string;

    image?: {
      type?: string;
      quality?: number;
    };

    html2canvas?: {
      scale?: number;
      useCORS?: boolean;
      logging?: boolean;
      backgroundColor?: string;
    };

    jsPDF?: {
      unit?: string;
      format?: string | number[];
      orientation?: "portrait" | "landscape";
    };

    pagebreak?: {
      mode?: string[];
      before?: string | string[];
      after?: string | string[];
      avoid?: string | string[];
    };
  }

  const html2pdf: any;
  export default html2pdf;
}